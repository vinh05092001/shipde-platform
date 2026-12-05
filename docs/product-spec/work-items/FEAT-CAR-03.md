# FEAT-CAR-03 — Manage a connected carrier account's permission profile

## Control

| Field | Value |
|---|---|
| Work Item ID | FEAT-CAR-03 |
| Feature ID | FEAT-CAR-03 |
| Status | IN_PROGRESS — A1 merged; A2 (AC-04) in progress; B and command integration pending |
| Delivery order | 32, S02, EPIC-CAR |
| Dependencies | TASK-FOUND-04, FEAT-AUTH-06, FEAT-RBAC-01/02, merged FEAT-CAR-02 A1 |
| Assigned author | CODEX (A1); Claude subagent (A2), by operator assignment |
| Difficulty | L4 |
| Risk | HIGH — granting authority on a private account |
| Reuse Decision | IN_REPO |
| Allowed paths | `apps/api/src/carrier-accounts/`, Slice CMD: `apps/api/src/shipment-cancel/`, `apps/api/src/shipment-create/shipment-create-account.ts`, `apps/api/src/labels/label-validity.supertest.spec.ts` (fixture profile only), `apps/api/test-manifest/`; Slice B: `apps/web/src/features/carriers/permission-profile/`, `apps/web/src/features/carriers/accounts/CarrierAccountsPanel.tsx`, `apps/web/src/features/carriers/accounts/api.ts` (export only), `apps/web/src/tests/carrier-permission-profile*.test.ts*`, `apps/web/e2e/carrier-permission-profile.interactions.spec.ts`; `apps/api/src/body-parsers.ts`, `apps/api/package.json`, `docs/product-spec/contracts/openapi.yaml`, generated `packages/contracts/src/openapi.ts`, this file, the FEAT-CAR-03 register and traceability rows |
| Reviewer | Independent high-tier Claude review of exact implementation head |
| Branch | feat/feat-car-03-b |
| Checkout and base | A1 merged #719, CMD merged #909, and A2 merged #911. Slice B delivery at .worktrees/20261205-pr932-delivery. |
| Pull Request | #932 (Slice B) |

## Business outcome and source references

A shop owner can grant or withdraw action permission on one connected account and see the committed choice in the account list. Carrier commands also require user permission, verified provider capability and the command's own preconditions.

- DEC-002 gives the shop control of its own carrier contracts. The vision requires real evidence of carrier outcomes and tenant isolation. [Baseline](../docs/00-control/BASELINE-AND-DECISIONS.md#product-decisions) · [Vision](../docs/01-product/PRODUCT-VISION-SCOPE.md#boundaries)
- CAR-02 connects accounts, CAR-03 separates observe and action, CAR-04 verifies the connection and CAR-06 records capabilities. EPIC-CAR follows FND. [Feature catalog §3](../docs/01-product/MASTER-FEATURE-CATALOG.md#3-carrier-accounts-and-configuration) · [Backlog](../docs/09-delivery/BACKLOG-DEPENDENCIES.md#epics)
- “Grant carrier action permission” requires an owner or explicitly delegated manager. BR-AUTH-18 governs assurance. UC-SHIP-01 and BR-EXC-02 require action permission at execution. [Approval matrix](../docs/02-business/RBAC-APPROVAL-MATRIX.md#approval-rules) · [Rules](../docs/02-business/BUSINESS-RULES-DECISION-TABLES.md) · [Use cases](../docs/02-business/USE-CASES.md)
- SCR-CAR-01 displays the profile. CarrierAccount.permission_profile takes two values. ST-CARRIER-ACCOUNT tracks verification independently. CAR-02 D7 supplies the initial OBSERVE account. [Screen](../docs/03-ux/SCREEN-SPECIFICATIONS.md#scr-car-01-carrier-accounts) · [Dictionary](../docs/04-data/DATA-DICTIONARY.md#carrier-account) · [States](../docs/02-business/STATE-MACHINES.md#carrier-account) · [CAR-02](FEAT-CAR-02.md#decisions-and-gaps)

## Decisions and slice plan

1. **A1, owner API (AC-01–03).** Use synchronous PUT on `/api/v1/carrier-accounts/{id}/permission-profile` with a single field, `permission_profile`. The existing GET collection supplies readback. Repeating the current value is a no-op. Serialize changes and commit the masked before/after audit with the update. After an ambiguous failure, read the current profile before deciding whether to submit again.
2. **Authority.** A1 requires the built-in owner, live `iam:grant_action_permission` and fresh server-verified MFA for either direction because this operation changes sensitive configuration. Derive the merchant from the session. Foreign, missing and legacy rows receive identical 404 errors. CAR-02 owns legacy migration and supplies explicit environment and profile on connected accounts.
3. **Data.** Reuse the constrained CAR-02 column and AuditLog. Return account ID, saved profile and request correlation. A TESTING account may record shop intent while CAR-04 establishes verification evidence. Reusing the existing row needs no migration, credential access, provider call, tier change or verification job.
4. **A2, delegated manager (AC-04).** Require explicit delegation to an operations manager with the grant and applicable shop, warehouse and carrier-account scopes. A system role name alone is insufficient.
5. **B, settings (AC-05).** Confirm ACTION on SCR-CAR-01, refetch after commit or ambiguous response, and show verification separately. Cover loading, empty, validation, forbidden/session expiry, partial verification, success and retry. Label controls in Vietnamese and restore keyboard focus.
6. **Command integration (AC-06).** Enforce the profile ceiling at each real action entry point as its verified capability and adapter ship. Command owners retain authorization, idempotency and timeout reconciliation. A1 only records the shop's decision.
7. **Slice CMD, command ceiling (AC-06).** Audit of the real carrier command entry points on main: shipment create (first attempt, retry and lookup) and shipment update already read the account through `activeAccount`, which refuses any profile but ACTION with 400 ACCOUNT_NOT_USABLE before a write or a carrier call. Shipment cancel read only the account environment, so an OBSERVE or legacy account could dispatch a cancel. Quotes, tracking polls and the recovery/fallback plans only read and stay open to OBSERVE. No pickup, label-fetch, claim or redelivery adapter is wired yet, so those paths have nothing to dispatch.
   - **D-CMD1.** One predicate `permitsCarrierAction` in `carrier-accounts/carrier-action-ceiling.ts` is the ceiling. `activeAccount` and the cancel planner both call it. Only the stored value ACTION permits; OBSERVE, null and any other value refuse.
   - **D-CMD2.** A new cancel is refused before the request row, the capability check and the adapter. The refusal is 409 CARRIER_ACTION_NOT_PERMITTED, not retryable, `next_action` GRANT_CARRIER_ACTION, and the shipment is unchanged. The planner checks the ceiling after the actor and shipment locks, the idempotent replay, the open-request check and the cancellable-state check. The capability check and dispatch follow only under ACTION. Nothing is recorded under the key, so the same key works after the owner grants ACTION. A shipment whose account row is missing has no stored profile and gets the same 409. Before this slice it was recorded MANUAL_REQUIRED.
   - **D-CMD3.** Each refusal commits one `CARRIER_ACTION_DENIED` audit row in its own write after the planning transaction ends. The row holds the shipment as entity, the account ID, the command name, a UUID-only correlation ID and the stored profile. It holds no tracking code or recipient data.
   - **D-CMD4.** Replaying a recorded request and reconciling an unknown outcome only read the carrier's state, so OBSERVE allows them. A withdrawal that commits after the planning transaction does not stop a cancel already claimed. This is the same check-then-act window every command has between authorization and dispatch.
   - **Deferred.** Create and update keep their existing 400 ACCOUNT_NOT_USABLE contract and add no denial audit. Pickup, label fetch, claim and redelivery commands must call `permitsCarrierAction` when their adapters ship. A2 remains pending.
8. **Slice B, SCR-CAR-01 profile control (AC-05).** Web only, on the merged A1 PUT and list. No API, contract or migration change.
   - **D-B1.** Each account row gets one control. On OBSERVE it offers "Cho phép thao tác", which first opens an inline confirmation. The confirmation states that the choice lets ShipDe send create, update and cancel commands and does not verify the connection. Only "Xác nhận cho phép thao tác" sends the PUT. Withdrawing to OBSERVE narrows authority, so it sends without confirmation.
   - **D-B2.** The profile shown is always the list's committed value, never the requested one. After a 200, an ambiguous answer (transport loss, timeout, 5xx, an undocumented status or a 200 that does not match the account and requested profile) or a 404, the control re-reads the list before allowing another change. If that re-read fails, the row keeps its old values, the control says the saved profile is unknown and offers "Tải lại"; changing stays disabled until a re-read succeeds. A stale answer for another session or an unmounted row is dropped.
   - **D-B3.** Verification is a separate line from permission. ACTION on an account that is not ACTIVE says commands stay blocked until a connection test succeeds (partial verification). ACTION on an ACTIVE account says each command still needs a carrier-verified capability. The row's status and evidence fields are unchanged.
   - **D-B4.** 403 FORBIDDEN locks the control with a message to ask the shop owner. 403 MFA_FRESH_AUTH_REQUIRED and 401 lock it with a "Đăng nhập lại" link that clears the session first. 400 and 413 say nothing was saved and allow another attempt. Server text is never rendered; only a safe correlation ID is.
   - **D-B5.** Keyboard: opening the confirmation focuses its confirm button, Escape or "Huỷ" closes it and returns focus to the row's control, which stays mounted (aria-disabled while saving) so focus is not lost after a save.
   - **Deferred.** Loading, empty and list-level forbidden/expired states are the CAR-02 Slice B panel states and stay as shipped. A2 (delegated managers) is separate; the control relies on the server's 403 and does not hide itself by role.
9. **Error envelope.** A route-scoped reader in `applyBodyParsers` reads the profile body (1 KiB, identity encoding, `application/json` only), so malformed or oversized bodies keep the canonical 400/413 envelope. The shared carrier-accounts filter catches everything, rebuilds only documented error members, maps other 4xx to HTTP_ERROR and 5xx to 503, logs only the class name and adds `next_action: LOGIN` to 401 SESSION_INVALID.

## Slice A2 — delegated operations manager (AC-CAR-03-04)

Outcome: an operations manager whom the owner explicitly delegated can change the profile of a carrier account inside their scopes; removing the delegation or the scope denies the very next request.

- **D-A2-1 Who is delegated.** Built-in owner (role OWNER, no custom role) keeps A1 authority. Otherwise the actor must have role `OPS_CSKH` (the operations manager membership), a merchant custom role (`custom_role_id`) and the live `iam:grant_action_permission` re-read under the A1 actor lock. No system role carries that permission, so a role name alone never authorizes. Every other role, including PLATFORM_ADMIN, gets 403 FORBIDDEN.
- **D-A2-2 Scopes.** The delegate's live `store_scopes`, `warehouse_scopes` and `carrier_account_scopes` are read on the same locked transaction and reuse the CAR-02 `accountScope` row filter, so the writable set equals the delegate's listed set. Missing warehouse or carrier-account scopes make the grant empty: 403 FORBIDDEN before any account lookup.
- **D-A2-3 Out of scope.** An account in the tenant but outside the delegate's scopes gets the same 404 and the same `carrier.permission_profile.denied` audit as a missing or foreign account (no existence oracle). Nothing changes on the row.
- **D-A2-4 Fresh MFA** stays required for delegates as for the owner (sensitive capability).
- **D-A2-5 Revocation.** Permissions and scopes are never cached: removing the permission from the custom role, clearing the custom role or narrowing scopes takes effect on the next request (403 or 404 respectively).
- No migration, no OpenAPI change (403/404 already documented), no UI. B (settings screen) and command integration remain deferred.

## Acceptance matrix

| AC/Test ID | Scenario | Expected result | Evidence required |
|---|---|---|---|
| AC-CAR-03-01 | A1. Freshly MFA-authenticated owner grants ACTION, repeats it, then withdraws it. | The list shows each saved profile. Each transition commits one masked audit with actor, before, after and correlation. Repeating ACTION adds no audit. Tier and verification state are preserved. | integration, HTTP + PostgreSQL |
| AC-CAR-03-02 | A1. Foreign owner targets an account, or caller lacks session, grant, owner authority or fresh MFA. | Missing, foreign and legacy accounts return the same 404. Invalid sessions return 401. Insufficient authority returns 403. Denials preserve the account and transition history and carry request correlation. | integration, HTTP + PostgreSQL |
| AC-CAR-03-03 | A1. Submit an invalid ID, unsupported profile, missing field or extra ownership field. | Validation returns canonical 400 before mutation and excludes submitted values. Only OBSERVE and ACTION are accepted. | unit, input boundary |
| AC-CAR-03-04 | A2. An explicitly delegated manager changes a scoped account, then loses the grant or resource scope. | Only the in-scope operation commits. Empty or revoked grants deny access on the next request. | integration, HTTP + PostgreSQL |
| AC-CAR-03-05 | B. Owner edits the profile in carrier settings, loses the response and reopens the account. | The screen recovers the committed profile from the list and displays verification separately. A forbidden user cannot change it. | e2e, SCR-CAR-01 |
| AC-CAR-03-06 | Command integration. Request a carrier action on an OBSERVE account or without verified support. | Execution stops before dispatch. ACTION permits further actor, capability and command checks. | integration, command and adapter spy |

## WHERE

- `prisma/schema.prisma:734` — existing permission_profile.
- `apps/api/src/carrier-accounts/carrier-accounts.service.ts:58` — scoped list projection.
- `apps/api/src/rbac/rbac.service.ts:780` — locked actor, role and session.
- `apps/api/src/carrier-accounts/carrier-accounts.controller.ts:37` — route and error filter.

## Verify & RED

From apps/api run `pnpm.cmd exec tsx --tsconfig tsconfig.json --test src/carrier-accounts/carrier-profile.unit.spec.ts` before and after implementing the input boundary. Equivalent direct runner from apps/api: `node --import tsx --test src/carrier-accounts/carrier-profile.unit.spec.ts`. AC-CAR-03-03 failed with `profileInput is not a function` on RED and passed on GREEN. All five focused CAR-02/CAR-03 unit tests passed. The controller runs the registered HTTP + PostgreSQL cases with isolated services.

## Verification commands

Run the focused carrier-account and shipment-cancel tests from apps/api with Bun, package typecheck and lint, contract check, documentation and strict Work Item validation, and git diff --check. A2 adds the delegated permission-profile path. Slice CMD verifies the shipment cancellation ceiling.

From apps/web, run the focused permission-profile Bun spec and the native Playwright interaction spec with one worker.
