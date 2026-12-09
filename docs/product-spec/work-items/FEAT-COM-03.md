# FEAT-COM-03 — Permission-aware bulk actions

## Control

| Field | Value |
| --- | --- |
| Work Item ID | `FEAT-COM-03` |
| Feature ID | `FEAT-COM-03` |
| Status | `IN_PROGRESS` |
| Delivery order | 22 |
| Dependencies | `TASK-FOUND-04`, `FEAT-AUTH-01`..`06`, `FEAT-USR-01`, `FEAT-USR-02`, `FEAT-RBAC-01`, `FEAT-RBAC-02`, `FEAT-ORG-01` |
| Assigned author | `CODEX` (Slice A1 cut by Codex pool profile codex-4 from the earlier `GEMINI` branch, with fixes by Claude, 2026-12-01, under the Operator's standing authorization) |
| Difficulty | `L4` |
| Reuse Decision | `IN_REPO` |
| Risk | HIGH — authorization, tenant isolation, privilege ceiling and destructive action safety |
| Allowed paths | Slice B4 adds `apps/web/src/components/users/bulk-status/**`, `apps/web/e2e/user-bulk-scopes.interactions.spec.ts` and this feature’s traceability row. `apps/api/src/` relevant bulk and action modules and tests; `apps/web/src/` relevant components, pages and tests; `apps/web/package.json`; `packages/contracts/src/`; `packages/config/src/`; `prisma/schema.prisma` and migrations; `docs/product-spec/contracts/openapi.yaml`; this Work Item and its register row |
| Reviewer | Claude reviews Codex-written code and Codex reviews Claude-written fixes (cross-family, exact head); L4 also needs the Operator's explicit sign-off |
| Branch | `feat/feat-com-03-b5b6-shop-csv` |
| Pull Request | Slice A1: #705 (merged from `feat/feat-com-03-a1-user-bulk`); Slice A2: #746 (merged); Slice A3: #831 (merged); Slice A4: #842 (merged from `feat/feat-com-03-a4-branch-warehouse-bulk`). Slice B1: new PR `[FEAT-COM-03] Slice B1: admins activate or suspend many users at once from the users list`; it supersedes the users part of #468. |

## Slice A (API)

### A1 — bulk framework and user activation

- **Allowed paths**: `apps/api/src/bulk/`, `apps/api/src/app.module.ts` (module wiring), `apps/api/package.json`, `packages/config/`, `packages/contracts/`, `packages/testkit/`, `prisma/schema.prisma`, `prisma/migrations/20261201000000_feat_com_03_bulk_actions/`, `docs/product-spec/contracts/openapi.yaml`, `docs/product-spec/work-items/FEAT-COM-03.md` and its row in `docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv`.
- **Also allowed**: `apps/api/src/users/users.service.ts`, `apps/api/src/users/owner-lock.ts`, `apps/api/src/users/users.controller.ts` (passes the session ID) and their unit specs (`users.unit.spec.ts`, `users.suspend-lock.unit.spec.ts`), only so single-user suspension, deactivation and demotion take the merchant lock bulk takes, re-check the actor, and lock and re-read the target before counting active owners (BR-USR-01 across entry points).
- `POST /api/v1/bulk-actions` accepts `users` with `activate` or `deactivate`. The DTO enforces the configured item limit, UUIDs, and confirmation plus a nonblank `params.reason` for deactivation (BR-USR-07). Every unsupported entity returns `UNSUPPORTED_BULK_ENTITY`. Request-level errors carry `meta.correlation_id`. Deferred entities and actions are rejected before execution (AC-COM-03-08, 09, 14).
- The API checks `iam:manage_users`, tenant membership and each user's store and warehouse scopes. It reports each success and failure, with separate ID lists for retry (AC-COM-03-01 through 05).
- The tenant row lock serializes batches and single-user suspension. Under it the caller is re-checked (`RbacService.lockAndAuthorizeActor`) before reservation, replay or mutation, and each target row is locked before its scopes are read. Keyed requests reserve before mutation, replay matching results after current scope checks, reject changed payloads and resume interrupted reservations. Per-item savepoints isolate failures (AC-COM-03-02, 06, 07).
- Only suspended users can transition to active, and only active users can transition to suspended. Activating an already active user retains the existing no-op response. Only an OWNER can change an OWNER. Self-suspension and suspension of the last active owner are guarded. Suspension revokes sessions through `SessionService.revokeTargetUserSessions` (AC-COM-03-10).
- Each status mutation writes one tenant-scoped user audit with masked identifiers. Session revocation retains its own audit (AC-COM-03-13).

### A2 — bulk scope assignment for users

- **Allowed paths**: `apps/api/src/bulk/` (new `bulk-scope.executor.ts`, its unit and Supertest specs, and wiring in `bulk.dto.ts` and `bulk.service.ts`), `apps/api/package.json` (test script), `packages/contracts/src/index.ts` (`BulkActionType.ASSIGN_SCOPES`), `packages/contracts/src/openapi.ts` (generated), `docs/product-spec/contracts/openapi.yaml`, this Work Item, its register row and its `TRACEABILITY.md` row.
- `POST /api/v1/bulk-actions` accepts `users` with `assign_scopes` and `params.store_scopes`, `params.warehouse_scopes` or both. It reuses the A1 request, idempotency, tenant lock, caller re-check, per-item savepoint and replay path unchanged (AC-COM-03-05, 06, 07).
- Per item, under the target row lock: tenant and current scope check (`ITEM_NOT_FOUND`, `SCOPE_FORBIDDEN`), then only an OWNER changes an OWNER (`FORBIDDEN`), then the caller's privilege ceiling from `enforceScopePrivilegeCeiling`, which is the single-user rule (`PRIVILEGE_ESCALATION_DENIED`). Valid items in the same request still succeed (AC-COM-03-11).
- A changed user gets one `USER_SCOPE_UPDATED` audit with the actor ID; an unchanged one succeeds with `note: UNCHANGED` and no audit (AC-COM-03-13).

Decisions (Claude, 2026-12-02, under the Operator's standing authorization; recorded for review):

1. **Replace, not merge.** Each supplied list replaces the user's list, matching `PATCH /users/{id}` and `PATCH /users/{id}/scopes`. An omitted list is kept. Rationale: one meaning for "assign" across entry points.
2. **Nonempty lists only.** An empty list returns 400 `EMPTY_SCOPE_LIST`. A user with an empty scope list is outside every bulk caller's scope (A1 `scopesOverlap`, empty scope denies), so an empty bulk assignment would strand the user and make its own keyed replay report `SCOPE_FORBIDDEN`. Removing all access stays a single-user change.
   Superseded (09/12): the empty-scope rule for bulk callers is replaced by the FEAT-USR-02 follow-up "user management QA fixes (09/12)" (PR #1453): the Owner and a `*` grant reach users with empty scope lists; other callers still need an overlapping scope. `EMPTY_SCOPE_LIST` is unchanged.
3. **No confirmation.** `confirm` is not required. BR-COM03-06 names deactivation; scope assignment does not revoke sessions or change status, and the request is already explicit about the new values.
4. **Store and warehouse only.** Carrier account scopes stay out of bulk, as the operator decision lists "assign branch/warehouse scopes". The A2 ceiling therefore checks only those two lists.
5. **Ceiling failure is per item.** The ceiling does not depend on the target, but it is reported per item after the tenant and owner checks, so foreign and missing IDs keep their identical `ITEM_NOT_FOUND` and the response shape stays the A1 per-item contract.
6. **Audit masking.** Audit arrays keep UUID and `*` grants and replace other scope names with `[REDACTED]`, as in the PR #480 repair rule for opaque scope names. Element validation is the single-user `validateScopeArray` (at most 50 elements of at most 64 characters, `*` or `[A-Za-z0-9_-]`), with fields reported under `params.`.

### A3 — CSV export of selected users

- **Allowed paths**: `apps/api/src/bulk/` (new `bulk-export.ts`, its unit and Supertest specs, wiring in `bulk.service.ts`, `bulk.controller.ts` (no-store header), `bulk-audit.ts` (exports the existing contact mask), `bulk-scope.executor.ts` (exports the existing audit scope mask) and the shared unit fixture), `apps/api/test-manifest/1680-bulk-export.txt`, `packages/contracts/src/index.ts` (`BulkActionType.EXPORT_CSV`, optional `csv`), `packages/contracts/src/openapi.ts` (generated), `docs/product-spec/contracts/openapi.yaml`, this Work Item, its register row and its `TRACEABILITY.md` row.
- `POST /api/v1/bulk-actions` accepts `users` with `export_csv`. It reuses the A1 request validation, `iam:manage_users` check, tenant lock, caller re-check and idempotency reservation unchanged. Nothing is mutated (AC-COM-03-12).
- One tenant-scoped read loads the selected users. Each item gets the A1 tenant and scope check (`ITEM_NOT_FOUND`, `SCOPE_FORBIDDEN`), and `data.csv` has one row per succeeded user from that same read, in request order (AC-COM-03-03, 05, 12).
- CSV: header `id,full_name_masked,email_masked,phone_masked,role,status,store_scopes,warehouse_scopes,created_at`, CRLF line ends and a final CRLF. Fields with a comma, quote or line break are quoted, with inner quotes doubled (RFC 4180). PII is masked (AC-COM-03-12): the name keeps one initial per word (`N*** V*** A***`), email and phone go through the bulk audit mask, and scope lists keep only UUID and `*` grants with other names `[REDACTED]`, as in the A2 audit. A cell whose first character, after leading whitespace, control, format (`Cf`) or zero-width characters (every Unicode `Default_Ignorable_Code_Point`, e.g. U+034F), is `=`, `+`, `-` or `@` (also full-width), or that starts with a tab or line break, gets a leading apostrophe (CSV injection).
- A keyed replay re-reads only the users that succeeded before and re-checks them against the caller's current scope. A user now outside it fails with `SCOPE_FORBIDDEN` and is left out of the rebuilt CSV (AC-COM-03-06).
- Every delivered export, replays included, writes one `USERS_BULK_EXPORTED` audit row (entity `BulkActionBatch`, the batch ID) with the actor, the exported user UUIDs, counts, a replay flag and a UUID-only correlation ID. It holds no names or contacts.

Decisions (Claude, 2026-12-03, under the Operator's standing authorization; recorded for review):

1. **CSV inside the JSON envelope.** `data.csv` is a string next to the A1 per-item results, so the per-item contract, partial failure and retry IDs stay the same for every action. The client saves it as a file. No UTF-8 BOM is added; the web client may add one for spreadsheets.
2. **Stored batches hold outcomes only.** `bulk_action_batches.results` keeps IDs and statuses, never row data, so no names or contacts persist outside `users`. A replay rebuilds the CSV from current rows, which also applies the current scope and any later masking.
3. **Every identifier masked.** AC-COM-03-12 requires masked PII in the export, so the name is masked too (one initial per word, fixed `***`, so length is not leaked) and the column is `full_name_masked`. Email and phone use the bulk audit mask; scope names use the A2 audit scope mask. The round 1 plain-name decision was withdrawn after review.
4. **Audit per export, not per row.** Export mutates nothing, so AC-COM-03-13's per-item rule does not apply. One row per delivered export records who exported which users; a replay delivers the data again and is audited too.
5. **`Cache-Control: private, no-store`** on every 200 from this endpoint, because export responses carry user rows.

### A4 — branches and warehouses: activate, deactivate and export

- **Allowed paths**: `apps/api/src/bulk/` (new `bulk-shop.executor.ts`, `bulk-shop-export.ts`, their unit and Supertest specs, wiring in `bulk.dto.ts` and `bulk.service.ts`, the A1 DTO spec), `apps/api/test-manifest/1730-bulk-shop.txt`, `packages/contracts/src/index.ts` (`BulkEntityType.BRANCHES`, `WAREHOUSES`, `WarehouseAuditEvent.WAREHOUSE_ACTIVATED`), `packages/contracts/src/openapi.ts` (generated), `docs/product-spec/contracts/openapi.yaml`, this Work Item, its register row and its `TRACEABILITY.md` row.
- `POST /api/v1/bulk-actions` accepts `branches` and `warehouses` with `activate`, `deactivate` and `export_csv`; `assign_scopes` stays users only (`INVALID_ACTION`). It reuses the A1 request validation, confirmation, tenant lock, caller re-check, idempotency reservation, replay and per-item savepoints unchanged (AC-COM-03-01, 02, 06 through 09, 14).
- Both entities need `iam:shop_config`, the permission their single-row endpoints need; `iam:manage_users` alone gets 403 before any read (AC-COM-03-04).
- Per item, under the target row lock: tenant (`ITEM_NOT_FOUND` for foreign and missing IDs alike), then scope. The caller's store (branches) or warehouse (warehouses) grant is decided by `orders/order-scope.ts` `orderScopes`: the system Owner is unscoped; other grants resolve to rows by ID or code; an empty grant denies (`SCOPE_FORBIDDEN`) (AC-COM-03-03, 05).
- `deactivate` never touches the default row (`CANNOT_DEACTIVATE_DEFAULT_BRANCH` / `CANNOT_DEACTIVATE_DEFAULT_WAREHOUSE`, BR-COM03-09). A row already in the requested status succeeds with `note` `ALREADY_ACTIVE` or `ALREADY_INACTIVE` and no audit. Each changed row writes one tenant-scoped `BRANCH_ACTIVATED`, `BRANCH_DEACTIVATED`, `WAREHOUSE_ACTIVATED` or `WAREHOUSE_DEACTIVATED` audit with the actor, a UUID-only correlation reason and the client IP hash (AC-COM-03-13).
- `export_csv`: one tenant-scoped read, the same per-item checks, RFC 4180 CSV through the A3 `csvCell` (formula guard). Branches: `id,name,code,phone_masked,status,is_default,created_at`. Warehouses: `id,name,code,contact_name_masked,contact_phone_masked,district,city,status,is_default,created_at`. One `BRANCHES_BULK_EXPORTED` or `WAREHOUSES_BULK_EXPORTED` audit per delivered export (UUIDs, counts and the client IP hash); a keyed replay rebuilds the CSV from current rows under the current scope (AC-COM-03-12).

Decisions (Claude, 2026-12-03, under the Operator's standing authorization; recorded for review):

1. **`iam:shop_config`, not `iam:manage_users`.** Bulk must not grant more than the single-row `POST /branches/{id}/deactivate` and `PATCH /warehouses/{id}` routes, which require `iam:shop_config`.
2. **Order scope, not the older single-row helpers.** `checkActorBranchScope` and `hasWarehouseAccess` match a grant against both ID and code; `orderScopes` resolves each grant to exactly one row, so a code that looks like another row's ID never reaches that row. Bulk follows the stricter rule the brief requires.
3. **No reason for shop deactivation.** BR-USR-07 is a user rule and the single-row branch and warehouse routes take none; `confirm: true` is still required (BR-COM03-06).
4. **Unchanged rows succeed.** Branches and warehouses have exactly two statuses, so a row already in the target status is a no-op success with a note (as A1 does for already active users) and writes no audit.
5. **Export columns.** Shop names, codes, district and city are business data and stay readable; phone numbers use the bulk contact mask, the warehouse contact person's name keeps one initial per word, and street addresses are left out (AC-COM-03-12 masked PII).
6. **Isolation.** The batch runs at READ COMMITTED under the merchant row lock (`FOR NO KEY UPDATE`), which branch create and update also take. Each target row is locked `FOR UPDATE` before it is read, so its status and default flag are current when checked; a statement after a lock wait sees rows committed while waiting. Warehouse code renames do not take the merchant lock, so a code grant resolves against the codes committed when the batch reads the caller's grants, as the single-row warehouse routes do.
7. **Client IP is hashed in shop audits.** BR-WH-07 and the FEAT-ORG-02 branch audit contract store a client IP hash, so both A4 audit paths use the single-row routes' rule (first 16 hex characters of the SHA-256). The A1 to A3 user audits keep the address as the single-user routes in `users.service.ts` do; FEAT-COM-03 states no IP rule of its own.

Slice A4 RED (2026-12-03): with the new `bulk-shop.unit.spec.ts` and the updated `bulk-dto.unit.spec.ts` against `origin/main`'s `bulk.service.ts` and `bulk.dto.ts`, 7 of 11 tests fail: every branch and warehouse request returns 400 `UNSUPPORTED_BULK_ENTITY`. With this branch all pass.

Slice A4 round 1 repair RED (2026-12-03, reviewed `2f40224c`): the new `bulk-shop.unit.spec.ts` test `BR-WH-07 status and export audits store the client IP hash` fails against `2f40224c`: the `WAREHOUSE_ACTIVATED` audit stores `203.0.113.42`, not `17af1cf3d1b5332c`. GREEN: all 7 tests in the file pass, covering status and export audits for both entities.

### Subsequent API PRs

| Slice | Scope | Acceptance |
| --- | --- | --- |
| A2 | User `assign_scopes` with the actor's privilege ceiling (#746) | AC-COM-03-11 and shared scope and audit criteria 05, 13 |
| A3 | `export_csv` for users, with masked identifiers, RFC 4180 escaping, formula protection and scope filtering on replay (#831) | AC-COM-03-12 and replay criteria 05, 06 |
| A4 | Branch and warehouse actions, including default-entity safeguards and export (#842) | Shared AC-COM-03-01 through 09, 12 through 14 and BR-COM03-09 |

### B1 — users list: bulk activate and suspend (web)

- **Allowed paths**: `apps/web/src/components/users/bulk-status/`, `apps/web/src/components/UserManagementTab.tsx` (selection column, bar and dialog wiring only), `apps/web/e2e/user-bulk-status*.ts`, `apps/web/e2e/admin-mfa-reset.interactions.spec.ts` (fixture for the new `/me` and `/roles` reads), `apps/web/playwright.interactions.config.ts`, `apps/web/src/tests/user-bulk-status.test.ts` and its entry in the `apps/web/package.json` test script, this Work Item, its register row and `TRACEABILITY.md`.
- **Scope**: SCR-USR-01 members tab gets row and header checkboxes, a selection bar (count, Kích hoạt lại, Tạm dừng, Bỏ chọn), a confirmation dialog on the existing `Sheet` (focus trap, Escape, focus return), an in-flight state and a per-item result with retry of the failed users only. It calls the merged `POST /api/v1/bulk-actions` for `users` with `activate` or `deactivate`. Acceptance AC-COM-03-15 to 21 for users and the dialog a11y part of AC-COM-03-22.
- **Out of scope**: branch and warehouse lists (A4), `assign_scopes` (A2) and `export_csv` (A3); each gets its own web slice.
- **Decisions** (Claude, 2026-12-02, under the Operator's standing authorization):
  - **D-B1-1 Permission**: the bar and checkboxes render only when `iam:manage_users` resolves from `GET /me` + `GET /roles` through `resolveRolePermissions`, the app shell's rule. Login `user.role` or `user.permissions` are never used. Any off-contract or failed answer denies; `custom_role_id` must be present and a UUID or `null` (`""` denies). A 403 status on either read locks bulk actions for the session before its body is read; a 401 resets and signs out. Bulk controls also render only where the tab shows the list: its pre-existing login-role gate (`isManageUsersForbidden`, on `main` before B1) still hides the table for some roles, so a custom-role holder whose login role is gated gets no bulk controls rather than a bar with no rows. Aligning that gate with `/me` + `/roles` is left to a later users-list slice.
  - **D-B1-2 Frozen command**: ids (lower-cased and de-duplicated, as the API echoes them), action, reason, `Idempotency-Key` and request id are fixed at submit. A network failure, 5xx or off-contract 200 keeps the command, and "Gửi lại đúng yêu cầu này" resends exactly it, so the API replays the stored batch. 400 and 409 settle; the next submit gets a new key. Retrying failed users is a new batch with a new key, because its body differs.
  - **D-B1-3 Strict decoding**: the 200 body must match `BulkActionResponse` with closed objects (`meta` allows `correlation_id` and the runtime `timestamp`), each item's `data` must be `{id, status}` (plus `note: ALREADY_ACTIVE` for activation) `batch_id` must be a UUID, and the results must hold exactly one outcome per sent id (no id twice, so never both SUCCEEDED and FAILED) with consistent counts and disjoint id lists. Anything else is "outcome unknown", never data.
  - **D-B1-4 Server text**: item and request errors show our Vietnamese copy per code; an unknown code gets a generic line (own-property lookup, so `__proto__` and other inherited names get it too). Only codes matching `^[A-Z][A-Z0-9_]{0,63}$` and a safe correlation id are shown; server messages never are.
  - **D-B1-5 Locking**: a 403 on the batch locks the dialog and the bar for the session, even if it arrives after the dialog state changed. While a batch is pending the dialog cannot close, Enter and repeat clicks send nothing and the selection is frozen. A 401 resets the bulk state and signs out. A new or ended session aborts in-flight requests and drops their answers. The lock and an unsettled frozen command live in an in-memory store keyed by the session token (never browser storage), so leaving the Team section and returning keeps them; another token, a 401 or a settled batch clears them. When the dialog closes and its opener is disabled or gone, focus returns to the selection count or the lock notice.
  - **D-B1-6 Cap**: more than 100 selected users (the API's default `BULK_ACTION_MAX_ITEMS`) disables the actions with a visible hint, rather than sending a request the API would refuse. The suspension reason is checked as the API checks it: at most 500 UTF-16 code units of the trimmed NFC reason that is sent.
- **Evidence**: `pnpm --filter @shipde/web test:interactions --workers=1` runs `e2e/user-bulk-status.interactions.spec.ts` (8 tests: permission gate, 403 on permission read, select/confirm/suspend with Enter and double-click ignored and partial-failure retry, activation with ALREADY_ACTIVE, lost and off-contract answers resent with one key, 403 lock, 400/409 settle with new keys, 401 sign-out) with axe on the dialog. Causal RED: four mutants (gate ignores the permission, action not bound in the decoder, 403 not locking, retry minting a new key) each failed the matching test and passed once restored.
- **Round-1 review (Codex, 8 P1, at `b5797e65`)**: fixed with `e2e/user-bulk-status-session.interactions.spec.ts` (6 tests: lock survives leaving the list, frozen key survives leaving the list, `/me` 401 signs out, `__proto__` item code, focus return after success and after 403, no bulk controls where the list is hidden) and `src/tests/user-bulk-status.test.ts` (duplicate-id and non-UUID `batch_id` decoding, `custom_role_id` `""`/missing/non-UUID, `/me` 401, UTF-16 reason length, store lifetime). Causal RED: with the fixes reverted every new interaction test failed for its own reason and 8 unit assertions failed (the store assertions target the new module); all pass with the fixes.

#### B2 — Bulk activation and suspension for branches and warehouses

B2 uses the existing branch and warehouse lists and the A4 `POST /api/v1/bulk-actions` command. Selection applies to the current page. The branch list respects the server's edit capability and the warehouse screen obtains `iam:shop_config` from the live role lookup. Both render no controls before permission is known or after the command refuses access. The API continues to enforce tenant, target and default-location constraints.

Suspension shows the selected names and requires confirmation. The UI reports progress, validates that every selected ID has exactly one server outcome, retries only the failed IDs with a new key and uses the original body and key when an outcome is uncertain. Changed sessions discard late results. Scope assignment and the full bulk CSV workflow remain separate work.

B2 may touch the branch and warehouse settings entry points, their list panels and management views, the shared warehouse export permission hook, `apps/web/src/features/shop-bulk-status/**`, the corresponding browser fixtures and tests, and this work item. AC-COM-03-15 through 22 are exercised for status changes on both location types by `apps/web/e2e/shop-bulk-status.interactions.spec.ts`. The test uses explicit API fixtures. The production build screenshots cover both confirmation dialogs at 1440×900 and 390×844.

## WHERE (key files)

- `apps/api/src/bulk/bulk.service.ts:33` — request checks, tenant lock, caller re-check under it and per-item savepoints.
- `apps/api/src/bulk/bulk-batch.store.ts:25` — tenant lock; `:29` idempotency reservation, replay with current scope, conflict.
- `apps/api/src/bulk/bulk-user.executor.ts:63` — target row lock, per-user scope, owner, self and status rules; session revocation through `SessionService.revokeTargetUserSessions`.
- `apps/api/src/bulk/bulk-audit.ts:10` — one masked audit row per mutated user.
- `apps/api/src/bulk/bulk-scope.executor.ts:17` — A2 scope params validation; `:72` per-item scope assignment (target lock, scope, owner, ceiling, audit).
- `apps/api/src/bulk/bulk-export.ts:34` — A3 CSV cell (formula guard, RFC 4180); `:76` tenant-scoped export with per-item scope check and replay re-check; `:108` export audit.
- `apps/api/src/bulk/bulk-shop.executor.ts` — A4 shop scope (`shopGrant` over `orderScopes`), per-item branch and warehouse status with default guard and audit, replay; `bulk-shop-export.ts` — A4 CSV and export audit.
- `apps/api/src/users/users.service.ts:1044` and `:1208` — single-user suspend (owner count under the shared merchant lock) and activate rules (BR-USR-04, BR-USR-05); the bulk rules must match them.

#### B3 — Export selected users

The users bulk toolbar offers **Xuất CSV đã chọn** through the existing `iam:manage_users` check. It sends only the selected page's user IDs to the A3 `export_csv` action. The server applies merchant scope and row-level permissions, masks identifiers, and builds the file. The browser checks that the outcome covers exactly the sent IDs, downloads CSV only when at least one row succeeded, and reports exported and skipped counts. A 403 locks bulk actions in the session and a 401 ends it. An unknown result can be retried with the same IDs and key. Changing the selection clears its retry. The CSV is never kept in browser storage.

Allowed paths for this slice: `apps/web/src/components/users/bulk-status/**`, `apps/web/e2e/user-bulk-export.interactions.spec.ts`, and Work Item, delivery register and traceability documentation. AC-COM-03-12, 19 and 21 use the existing A3 HTTP tests and the new Chromium cases for selected IDs, partial outcome, retry with the original command, and HTTP 403. Run `bun run test:interactions -- e2e/user-bulk-export.interactions.spec.ts --workers=1` in `apps/web`, plus the UI audit and production screenshots at 1440 and 390.

#### B4 — Assign scopes to selected users

An administrator with `iam:manage_users` can replace branch scopes, warehouse scopes or both for selected users. An empty dimension stays unchanged. The chooser reuses the scoped, paginated location APIs. When the actor has explicit scopes but lacks list access, the chooser can use only their own scope keys from `GET /me`. The all-locations option requires the owner role or a wildcard grant for that dimension. The A2 service still verifies the actor's authority and each selected user.

The submitted IDs and scope changes are frozen alongside the existing Idempotency-Key. An uncertain outcome replays the same request. A settled partial result allows a new request for the failed users using the same draft. The client accepts success only with a matching user ID and the submitted dimension values, and does not render server error messages.

Accept AC-COM-03-11 and the selection, partial outcome and retry paths of AC-COM-03-16, 19, 20 and 21. The first Chromium check failed because the bulk scope action was absent. Thirty serial Chromium cases passed, including selected-user replacement, unchanged omitted fields, same-key replay, partial retry and the delegated actor without branch catalogue rights. Web lint, typecheck and the bulk status unit assertions passed. UI audit and the production build passed. The 1440 and 390 production views with synthetic responses were manually inspected with no document overflow or browser errors.

#### B5/B6 — Export selected branches and warehouses

Shop owners and delegated staff with `iam:shop_config` can export their current-page selection from the branch or warehouse settings list. The shared B2 toolbar submits the A4 command. The result sheet offers the server file when at least one row succeeded and shows which locations were skipped. Closing it keeps the selection and does not refresh the list. A retry after an uncertain response uses the original IDs and key. Retrying settled failures sends just the failed IDs with a new key.

The browser checks the result partition, the entity-specific header, RFC 4180 fields, contact masks, formula prefixes and the exact set of successful IDs before offering a download. A4 owns masking and authorization. The browser keeps the file in memory until the sheet closes or the page or session changes.

Allowed paths are `apps/web/src/features/shop-bulk-status/**`, `apps/web/e2e/shop-bulk-status.interactions.spec.ts`, this Work Item and its register and traceability rows. The existing A4 and B2 flows cover AC-COM-03-04 through 06, 08, 12, 15, 16 and 18 through 22 for these two exports. Run `bun run test:interactions e2e/shop-bulk-status.interactions.spec.ts --workers=1` in `apps/web`.

On base `3b8be6dff9914cccbc16e957fa4dd73b03fc3e7f`, the new Chromium scenario failed at the missing export button after selecting two branches. With B5/B6, all 16 serial Chromium scenarios passed. Axe found zero violations in the tested dialogs. The UI audit passed with zero style violations. Production screenshots in `shipde-ops/shots/20261205-com03b5b6/` show selection and partial results on both routes at 1440×900 and 390×844 using synthetic responses. All eight captures had zero horizontal overflow and zero browser errors. The web build, typecheck, lint, 158 web unit test files and seven A4 unit cases passed. Live database integration was outside this UI verification.

## Verify & RED

Slice A1 adds `POST /api/v1/bulk-actions`, which does not exist on `main`. RED is the Supertest suite run with only the test present: the authenticated request must reach the router and fail its `200` assertion with `404`. A failed login or setup is not RED. Record the command and output in the PR.

```sh
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test --test-concurrency=1 src/bulk/bulk-owner-races.supertest.spec.ts src/bulk/bulk-requests.supertest.spec.ts src/bulk/bulk-users.supertest.spec.ts src/bulk/bulk-batches.supertest.spec.ts src/bulk/bulk-scopes.supertest.spec.ts src/bulk/bulk-export.supertest.spec.ts src/bulk/bulk-shop.supertest.spec.ts
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/bulk/bulk-dto.unit.spec.ts src/bulk/bulk-batch.unit.spec.ts src/bulk/bulk-users.unit.spec.ts src/bulk/bulk-errors.unit.spec.ts src/bulk/bulk-scopes.unit.spec.ts src/bulk/bulk-export.unit.spec.ts src/bulk/bulk-shop.unit.spec.ts src/users/users.suspend-lock.unit.spec.ts
```

Slice A2 RED: on `main` the A1 DTO test asserted that `assign_scopes` returns 400 `INVALID_ACTION`; that assertion is removed here because the action now exists. With the new `bulk-scopes.unit.spec.ts` against `main`'s `bulk.dto.ts` and `bulk.service.ts` (2026-12-02), all 4 tests fail: the service rejects `assign_scopes` with 400 `VALIDATION_ERROR` and the DTO with `INVALID_ACTION`. With this branch they pass.

Slice A3 RED: on `main` the A1 DTO test asserted that `export_csv` returns 400 `INVALID_ACTION`; it now asserts that for an action that still does not exist (`delete`). With the new `bulk-export.unit.spec.ts` against `main`'s `bulk.service.ts` (2026-12-03), both export tests fail: `export_csv` falls through to the status executor and returns no CSV. With this branch all 4 pass.

Slice A3 round 1 repair RED (2026-12-03, reviewed `dea72231`): with the updated `bulk-export.unit.spec.ts` against `dea72231`'s `bulk-export.ts`, 4 of 6 tests fail: `csvCell` returns U+034F followed by `=1+1` without the apostrophe, `maskedName` does not exist, the header is `id,full_name,...` and the row holds the plain name and scope codes (`=HYPERLINK(...)`, `north`). GREEN: all 6 pass, including every code point of the Default_Ignorable_Code_Point and `Cf` ranges followed by `=`, `+`, `-`, `@` and `＝`; `bulk-scopes.unit.spec.ts` still passes.

The Supertest suite needs its own PostgreSQL and Redis, never the shared development stores.

## Business outcome and sources

Operators can execute authorized bulk actions on multiple records across organizational entities, observe per-item progress and granular truthful outcomes, and recover or retry individual failures without re-running successful items.

### Operator decision

> [!IMPORTANT]
> **HUMAN DECISION (operator, 2026-10-29, delegated to coordinator: optimise for user experience):**
> FEAT-COM-03 scope:
> 1. **Shared bulk-action framework**:
>    - Multi-select in lists (server endpoints and data contracts in this backend run; UI next run).
>    - Server endpoint accepting up to a configured max limit of IDs (`BULK_ACTION_MAX_ITEMS` in configuration, failing closed if exceeded).
>    - Per-item result (succeeded / failed with canonical error code and message).
>    - Idempotency key handling (`Idempotency-Key` header or body parameter, request hashing, replay protection, conflict detection).
>    - One immutable, tenant-scoped audit record per mutated item with PII/phone/email masked and secrets excluded.
>    - Partial-failure UX contract returning `failed_ids` and `succeeded_ids` enabling retry of failed items only.
>    - Explicit confirmation step for destructive actions (`confirm: true` required for `deactivate`).
>    - Permission and FEAT-RBAC-02 resource scope (`store_scopes`, `warehouse_scopes`) evaluated server-side per item.
> 2. **First actions on existing entities**:
>    - `users`: activate, deactivate (suspend with session revocation & last-owner protection), assign branch/warehouse scopes (with privilege ceiling enforcement), export selected rows (RFC 4180 CSV).
>    - `branches`: activate, deactivate (default branch protection), export selected rows (CSV).
>    - `warehouses`: activate, deactivate (default warehouse protection), export selected rows (CSV).
> 3. **Exclusions**: Orders, shipments, and carrier actions are strictly OUT of scope for this item (deferred to later features requiring asynchronous approval and financial reconciliation).

### Source references

- `docs/product-spec/docs/00-control/BASELINE-AND-DECISIONS.md` — DEC-002: Tenant and scope isolation.
- `docs/product-spec/docs/01-product/MASTER-FEATURE-CATALOG.md` — FEAT-COM-03: Bulk actions ("Permission-aware, progress and partial failure report").
- `docs/product-spec/docs/01-product/PRODUCT-VISION-SCOPE.md` — Non-negotiable product rules: strict tenant isolation, no cross-tenant existence oracle.
- `docs/product-spec/docs/02-business/RBAC-APPROVAL-MATRIX.md` — Server-side permission and scope enforcement; privilege ceiling rules.
- `docs/product-spec/docs/05-api-integrations/INTERNAL-API.md` — Canonical error envelope, correlation ID, idempotency key convention.
- `docs/product-spec/docs/05-api-integrations/ERROR-IDEMPOTENCY-RETRY.md` — Idempotency conflict (409), canonical error codes.

## Preconditions and dependencies

- Foundation identity, tenancy, roles, and scope foundation items (`TASK-FOUND-04`, `FEAT-AUTH-01`..`06`, `FEAT-USR-01`, `FEAT-USR-02`, `FEAT-RBAC-01`, `FEAT-RBAC-02`, `FEAT-ORG-01`) are merged in the delivery register.
- Permission catalog includes `iam:manage_users` and `iam:shop_config`.
- User model supports `store_scopes` and `warehouse_scopes`.
- The earlier blocker note is cleared pursuant to the operator decision of 2026-10-29.

## Author boundary and scope

Gemini implements:
1. Shared bulk action framework module (`apps/api/src/bulk/`) with NestJS controller, service, DTOs, and lifecycle wiring.
2. Configuration validation for `BULK_ACTION_MAX_ITEMS` (default 100, bounded 1..1000, fail closed if invalid).
3. Entity action handlers for:
   - `users`: activate, deactivate (suspend), assign_scopes (`store_scopes`, `warehouse_scopes`), export_csv.
   - `branches`: activate, deactivate, export_csv.
   - `warehouses`: activate, deactivate, export_csv.
4. Database model and migration for `bulk_action_batches` to persist idempotency keys, request hashes, per-item execution summaries, and statuses.
5. Entity models and migrations for `Branch` and `Warehouse` (compatible with `FEAT-ORG-02` and `FEAT-WH-01` schemas) to enable concrete execution and verification.
6. Server-side RBAC and FEAT-RBAC-02 scope checks per item:
   - Unauthorized items fail with canonical `FORBIDDEN` / `SCOPE_FORBIDDEN` without aborting remaining valid items.
   - Privilege ceiling enforced: actor cannot assign branch/warehouse scopes they do not hold.
7. Truthful per-item result response envelope with `succeeded_ids`, `failed_ids`, and granular item errors.
8. One tenant-scoped audit record per mutated item with phone/email masked.
9. Comprehensive unit tests and Supertest test suite.
10. Contracts and OpenAPI schema updates.

Out of scope:
- UI components (scheduled for next run).
- Bulk actions on orders, shipments, or carrier accounts (explicitly deferred).

## Business rules and edge cases

- `BR-COM03-01`: Every bulk action requires valid session authentication and tenant membership (`merchant_id`).
- `BR-COM03-02`: Maximum item cap is loaded from configuration (`BULK_ACTION_MAX_ITEMS`). Submissions exceeding the cap fail closed with 400 `VALIDATION_ERROR` (`MAX_ITEMS_EXCEEDED`). Submissions with empty ID list fail closed with 400 `VALIDATION_ERROR` (`EMPTY_ID_LIST`).
- `BR-COM03-03`: Each item is executed independently. Failure of one item (e.g., non-existent, forbidden scope, business rule violation) does not roll back or abort other valid items. Response HTTP status is 200 OK with `is_partial_failure: true` when mixed outcomes occur.
- `BR-COM03-04`: Cross-tenant target IDs return 404 `ITEM_NOT_FOUND` to prevent existence discovery across tenant boundaries.
- `BR-COM03-05`: Idempotency keys prevent double execution. Identical replay (same tenant, operation, key, request hash) returns the cached outcome immediately. Replay with modified payload fails with 409 `IDEMPOTENCY_CONFLICT`.
- `BR-COM03-06`: Destructive actions (e.g. `deactivate`) require explicit confirmation (`confirm: true`). Submissions without confirmation fail closed with 400 `CONFIRMATION_REQUIRED`.
- `BR-COM03-07`: Privilege ceiling: non-owner actor cannot assign store or warehouse scopes broader than their own granted scopes (unless holding wildcard `*`).
- `BR-COM03-08`: User deactivation enforces safety invariants: self-deactivation is prohibited (`SELF_SUSPENSION_PROHIBITED`), sole active owner cannot be deactivated (`CANNOT_REMOVE_LAST_OWNER`), and active device sessions are revoked.
- `BR-COM03-09`: Branch and warehouse deactivation prevent deactivating the tenant's current default entity (`CANNOT_DEACTIVATE_DEFAULT_BRANCH` / `CANNOT_DEACTIVATE_DEFAULT_WAREHOUSE`).
- `BR-COM03-10`: Every mutated item generates exactly one audit log entry scoped to the tenant, with sensitive PII masked.
- `BR-COM03-11`: Unsupported entity types (e.g. `orders`, `shipments`) fail closed with 400 `UNSUPPORTED_BULK_ENTITY`.

## Acceptance matrix

| AC / Test ID | Scenario | Expected result | Evidence required |
| --- | --- | --- | --- |
| `AC-COM-03-01` | Bulk action execution with valid items | 200 OK; all items processed; `results` list each item `SUCCEEDED`; `success_count` equals total; `failed_ids` empty | Unit & Supertest integration tests |
| `AC-COM-03-02` | Selection contains valid and failing items (partial failure) | 200 OK; truthful per-item outcomes; `is_partial_failure: true`; `succeeded_ids` and `failed_ids` clearly partitioned | Unit & Supertest integration tests |
| `AC-COM-03-03` | Item belongs to another tenant or does not exist | Item outcome is `FAILED` with 404 `ITEM_NOT_FOUND`; no cross-tenant data leaked or modified | Multi-tenant isolation test |
| `AC-COM-03-04` | Actor lacks permission for entity type | 403 `FORBIDDEN` for entire request before any mutation | RBAC permission test |
| `AC-COM-03-05` | Actor has restricted store/warehouse scope and targets items outside scope | Scoped items fail with 403 `SCOPE_FORBIDDEN`; authorized items succeed | Scope enforcement test |
| `AC-COM-03-06` | Replay request with same idempotency key and matching payload | 200 OK; cached batch result returned without re-executing mutations | Idempotency replay test |
| `AC-COM-03-07` | Replay request with same idempotency key and altered payload | 409 `IDEMPOTENCY_CONFLICT`; no mutation executed | Idempotency conflict test |
| `AC-COM-03-08` | Request exceeds configured `BULK_ACTION_MAX_ITEMS` or provides empty list | 400 `VALIDATION_ERROR` with canonical field errors; zero mutations | Validation negative test |
| `AC-COM-03-09` | Destructive action submitted without `confirm: true` | 400 `CONFIRMATION_REQUIRED`; zero mutations | Destructive confirmation test |
| `AC-COM-03-10` | Bulk user deactivation protects last owner and prevents self-deactivation | Target user violating rule reports failure (`CANNOT_REMOVE_LAST_OWNER` / `SELF_SUSPENSION_PROHIBITED`); other users deactivate | Business invariant test |
| `AC-COM-03-11` | Bulk assign scopes enforces actor privilege ceiling | Attempting to assign unheld scopes reports failure; valid assignments update `store_scopes` and `warehouse_scopes` | Privilege ceiling test |
| `AC-COM-03-12` | Bulk export selected rows to CSV | 200 OK; returns valid CSV formatted string with correct headers, escaped fields, and masked PII | CSV export test |
| `AC-COM-03-13` | One audit log recorded per mutated item | `audit_logs` table contains exactly one record per succeeded item with masked PII and actor ID | Audit trail test |
| `AC-COM-03-14` | Unsupported entity requested (orders / shipments) | 400 `UNSUPPORTED_BULK_ENTITY` with actionable explanation | Negative entity test |
| `AC-COM-03-15` | Bulk action UI in users, branches, and warehouses lists with multi-select | Checkboxes rendered on header & rows; selection count badge updates accurately | Web UI state test (`bulk-actions-states.test.ts` S2, S9, S10) |
| `AC-COM-03-16` | Action bar appearance and buttons | Rendered on selection; displays actions for entity type; clear selection resets | Web UI state test (`bulk-actions-states.test.ts` S2, S9, S10) |
| `AC-COM-03-17` | Destructive action confirmation dialog | Explicit warning of session revocation & guards; requires confirmation click before API call | Web UI state test (`bulk-actions-states.test.ts` S4) |
| `AC-COM-03-18` | In-flight progress state indicator | Progress indicator/spinner displayed during processing | Web UI state test (`bulk-actions-states.test.ts` S5) |
| `AC-COM-03-19` | Per-item truthful results report modal | Granular success/failure badges, canonical error codes and Vietnamese explanations | Web UI state test (`bulk-actions-states.test.ts` S6, S7) |
| `AC-COM-03-20` | Partial failure state & retry failed items only | Partial failure banner; retry button filters selection to `failed_ids` only | Web UI state test (`bulk-actions-states.test.ts` S6) |
| `AC-COM-03-21` | UI permission enforcement from API (no hardcoded roles) | User permissions checked dynamically; unauthorized/unknown users fail closed | Web UI state test (`bulk-actions-states.test.ts` S1, S3) |
| `AC-COM-03-22` | Accessibility (a11y) standards gate | Zero a11y violations across all components | `tsx scripts/verify-a11y.ts` |

## Verification commands

```bash
# Configuration & Hardcode checks
node scripts/ai/check-no-hardcode.mjs

# Accessibility Gate
pnpm exec tsx scripts/verify-a11y.ts

# Formatting
pnpm exec prettier --check docs/product-spec/work-items/FEAT-COM-03.md docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv apps/api/src/bulk/* apps/web/src/components/bulk/* apps/web/src/tests/bulk-actions-states.test.ts packages/config/src/* packages/contracts/src/*

# TypeScript compilation
pnpm typecheck

# Linting
pnpm lint

# Backend Unit tests
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/bulk/bulk-dto.unit.spec.ts src/bulk/bulk-batch.unit.spec.ts src/bulk/bulk-users.unit.spec.ts src/bulk/bulk-errors.unit.spec.ts src/bulk/bulk-scopes.unit.spec.ts src/users/users.suspend-lock.unit.spec.ts

# Supertest HTTP integration tests
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test --test-concurrency=1 src/bulk/bulk-owner-races.supertest.spec.ts src/bulk/bulk-requests.supertest.spec.ts src/bulk/bulk-users.supertest.spec.ts src/bulk/bulk-batches.supertest.spec.ts src/bulk/bulk-scopes.supertest.spec.ts

# Frontend Web tests
pnpm --filter @shipde/web test
```

## Follow-up (outside FEAT-COM-03, non-blocking)

- The app-wide malformed-JSON response has no `meta.correlation_id`, because the Express body parser rejects the body before routing reaches any controller filter. The bulk endpoint's guarantee therefore starts once bulk request handling starts. Fixing it needs a global bootstrap change, which this Work Item does not make.

## Codex review record

| Review round | Commit | Verdict | Findings resolved |
| --- | --- | --- | --- |
| Round 1 | 9d15ae6 | PASS (Backend) | Initial implementation of bulk framework, DB model, migration, RBAC scope enforcement and first actions |
| Round 2 | da6a04b | READY_FOR_CODEX | Complete Step 2 Web UI for users, branches, warehouses lists: multi-select, action bar, confirm step for destructive actions, per-item results with retry of failed items only, progress and partial-failure states, API permission derivation without role hardcodes, and web tests per state |
| Round 3 | da6a04b | CHANGES_REQUIRED | Address review P0/P1 findings |
| Round 4 | Current | READY_FOR_CODEX | Fix review findings P0/P1: restore origin/main ORG-02 atomic default branch and ci-gate; add atomic bulk idempotency reservation upfront; move last-owner count and default branch/warehouse check inside transaction with row lock; fix supertest cleanup, IDEMPOTENCY_CONFLICT, SELF_SUSPENSION_PROHIBITED, export_csv RFC 4180 format, branch/warehouse fixture schemas; remove hardcoded roles from UserManagementTab and bulk.service; fetch live tenant branches and warehouses with fallback; fix default store flag to boolean; link real settings pages for warehouse creation and branch/warehouse edit; fix scope overlap rejection on empty scopes and enforce carrier_account_scopes ceiling; fix assign scopes modal and optimistic status; remove duplicate matrix bulk bar. |
| A3 round 1 | dea72231 | CHANGES_REQUIRED | P1 plain `full_name` in the export (AC-COM-03-12): name masked, scope names masked, header `full_name_masked`. P1 zero-width set missed U+034F and other default-ignorables: guard now skips `\s`, `Cc`, `Cf` and every `Default_Ignorable_Code_Point`. |
| A3 round 2 | pending | READY_FOR_CODEX | Pending review |
| A4 round 1 | 2f40224c | CHANGES_REQUIRED | P1 bulk shop status and export audits stored the raw client IP (BR-WH-07, FEAT-ORG-02): both now store the single-row routes' SHA-256 hash (`hashShopAuditIp`). |
| A4 round 2 | pending | READY_FOR_CODEX | Pending review |

## PR #480 review repair evidence (2026-11-02)

Repair baseline and supplied reviewed SHA: `a3b24fccc5a26827ad4c36e2ac886c27d29d6343`. Both rounds supplied in `.oc/history.md` (rounds 2 and 3) and `.oc/review.txt` were read in full. This is author repair evidence; independent review remains required.

| Review finding | Repair and negative evidence |
| --- | --- |
| 2, uppercase UUID replay | UUIDs are canonicalized before new hashing and execution deduplication. Replay CSV retains only currently authorized success IDs, matched without case sensitivity and parsed as complete records. HTTP tests cover all three entities, multiline private text, scope reduction, duplicate/case variants, and exact legacy request hashes. |
| 3 and 9, PostgreSQL proof | The no-argument trigger and matching cleanup remain intact. The bulk HTTP suite is registered with `node:test`, invoked with `--test` by the API package, and fails closed without PostgreSQL. Real trigger rollback, sibling mutation, durable reservation, one audit and replay assertions remain mandatory; they are not replaced by mocked evidence. |
| 4, keyed reservation | Existing tenant lock and upfront `IN_PROGRESS` reservation are preserved. The linked idempotency contract guarantees replay for a supplied key; the optional request key does not define deduplication by body alone. HTTP tests distinguish independent unkeyed requests from keyed replay. |
| 7, audit masking | Free-form name/code/address/reason/bank metadata is fully redacted regardless of value type; shared recursive secret masking and phone/email masks remain. HTTP negatives cover strings, numeric bank-like values, objects and arrays. Opaque scope names and account numbers are also redacted, retaining only UUIDs and wildcard grants in audit arrays. The added scope audit negative failed before its fix. Earlier tests still cover all seven mutation handlers. |
| 10, formula injection | Fresh and previously cached CSV cells beginning with formula characters or leading control/whitespace formula prefixes are encoded as text before RFC 4180 escaping. HTTP tests cover users, branches and warehouses. |
| 11, malformed scopes | Every supplied scope field must be an array and every element a nonempty string; empty arrays still mean no grants. HTTP negatives assert no transaction, mutation, batch or audit for invalid input. |
| 12, key validation | Body and both header aliases are individually validated before execution, including sources shadowed by another key. Keys retain existing precedence and case, allow control-free opaque text, and must fit the database's 255-character limit. |

The initial new regression run failed 75 tests (77 total including nested tests); the separate legacy-cache compatibility negative also failed before its fix. The final bulk unit/controller HTTP suite passes 129/129, zero skips. The original 47 tests were green before changes and remain green, including tenant write predicates, empty-scope deny, sanitized exceptions, savepoints, last-owner/self/default guards and interrupted-batch recovery. HTTP unit fixtures override authentication and persistence; they do not prove live PostgreSQL behavior.

The current commands, exact outcomes, complete finding inventory and AC-01 through AC-22 evidence mapping are in `.oc/pr-body.md`. Earlier gate results from other runs are not current evidence. The operator's sandbox instruction prohibits Git writes and Docker operations: no fetch, merge, commit or push was attempted. The coordinator must commit the reviewed working tree and run live CI checks.

## Residual limitations

- `BLOCKED_BY_SANDBOX`: PostgreSQL integration cannot execute with the stopped local services and prohibited Docker access. The suite now fails rather than reporting an offline pass. Live acceptance, concurrency and rollback proof require coordinator/CI execution.
- Resolved 2026-12-01 under the Operator's standing authorization: `docs/product-spec/contracts/openapi.yaml` is an allowed path, and it documents `POST /api/v1/bulk-actions` for Slice A1 (users, activate/deactivate). Later slices extend the enums.
- Resolved 2026-12-01 under the Operator's standing authorization: the migration is `20261201000000_feat_com_03_bulk_actions`, dated after every migration on `main`. It creates only `bulk_action_batches`; `branches` and `warehouses` already come from FEAT-ORG-02 and FEAT-WH-01.
- `NEEDS_DECISION` if review finding 4 intends deduplication without a key: the linked specifications define same-key replay, not an at-most-once window for identical bodies without keys. No new mandatory-key rule or implicit deduplication window was invented.
- User-facing acceptance `AC-COM-03-15` through `AC-COM-03-21` for users is covered by Slice B1; the branch and warehouse lists, scope assignment and export screens, and the full-page a11y run of AC-COM-03-22 remain for later web slices.
- Orders, shipments and carrier actions remain excluded. Remote CI and fresh independent review have not run for this repair.


## Slice B1 verification on the current web shell

The shared users screen passes the UI audit after replacing decorative icons and the browser invitation prompt with the existing Sheet. Focused native Chromium passed 21 bulk-status and MFA scenarios. The production Next route was inspected at desktop 1440 and mobile 390 with no horizontal overflow or browser errors. A separate browser check verified that keeping an invitation sends no request and confirming sends one cancellation.
