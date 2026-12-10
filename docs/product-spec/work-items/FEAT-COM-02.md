# FEAT-COM-02 — Page, filter and sort a shop list on the server

## Control

| Field | Value |
| --- | --- |
| Work Item ID | `FEAT-COM-02` |
| Feature ID | `FEAT-COM-02` |
| Status | `IN_PROGRESS` |
| Delivery order | 21, S01, Shared platform |
| Dependencies | `TASK-FOUND-04` (registered). The first consumer uses merged `FEAT-AUTH-06`, `FEAT-RBAC-01`, `FEAT-RBAC-02` and `FEAT-WH-01`. |
| Assigned author | `CLAUDE` |
| Difficulty | `L3` |
| Reuse Decision | `IN_REPO` |
| Risk | MEDIUM. A list query can leak another tenant's or another scope's rows or counts, or accept an arbitrary predicate. |
| Allowed paths | AC-11 live acceptance adds `apps/web/e2e/live/scoped-lists.live.ts` and `apps/web/e2e/live/list-fixtures.ts` and extends the existing `apps/web/e2e/live/live-stack.ts` with its marked-database list setup. B6 adds `apps/web/src/features/user-list/user-saved-views.ts`, `apps/web/e2e/user-saved-views.interactions.spec.ts`, and updates `apps/web/src/components/UserManagementTab.tsx` for saved views and adjustable table columns. B5 adds the shared saved-view controls and decoder in `apps/web/src/features/saved-list-views/*`, the branch saved-view adapter and panel, `apps/web/src/components/BranchManagementView.tsx` (custom display fields), the existing warehouse adapter and wrapper, and `apps/web/e2e/branch-saved-views.interactions.spec.ts`. A4 adds `prisma/migrations/20261207003000_feat_com_02_saved_list_keys/migration.sql` and updates the saved-view module, tests and contracts listed below. B4 adds `apps/web/src/features/user-list/*`, `apps/web/src/components/UserManagementTab.tsx` (server-list mode, canonical role filter/edit options, pager, recovery states and bulk selection clearing), `apps/web/src/tests/user-list-query.test.ts`, `apps/web/e2e/user-list-fixtures.ts`, `apps/web/e2e/user-list.interactions.spec.ts`, `apps/web/e2e/admin-mfa-reset.interactions.spec.ts` (ListUsersResponse meta fixture only) and `apps/web/e2e/user-bulk-status-fixtures.ts` (ListUsersResponse meta fixture only). A3b adds `apps/api/src/users/user-list.policy.ts`, `apps/api/src/users/users.controller.ts`, `apps/api/src/users/users.service.ts` (list method only), `apps/api/src/users/users.dto.ts` (drops the list DTO), `apps/api/src/users/users.unit.spec.ts` (list calls and mock only), `apps/api/src/lists/user-list.unit.spec.ts`, `apps/api/src/lists/user-list.supertest.spec.ts` and `apps/api/test-manifest/1710-user-list.txt`. B3 adds `apps/web/src/features/branch-list/*`, `apps/web/src/app/settings/branches/page.tsx`, `apps/web/src/components/BranchManagementView.tsx` (server-list mode only), `apps/web/e2e/branch-list.interactions.spec.ts`, `apps/web/e2e/branch-list-recovery.interactions.spec.ts`, `apps/web/e2e/branch-list-fixtures.ts`, `apps/web/e2e/branch-list-harness.ts` and `apps/web/playwright.interactions.config.ts` (test match). A3a adds `apps/api/src/branches/branch-list.policy.ts`, `apps/api/src/branches/branches.controller.ts`, `apps/api/src/branches/branches.service.ts` and `apps/api/src/branches/branches.unit.spec.ts` (call sites and mock only). A1 and A2: `apps/api/src/lists/*`, `apps/api/src/warehouses/warehouse-list.policy.ts`, `apps/api/src/warehouses/warehouses.controller.ts`, `apps/api/src/warehouses/warehouses.service.ts`, `apps/api/src/warehouses/warehouses.unit.spec.ts` (mock only), `apps/api/package.json`, A2: `prisma/schema.prisma`, `prisma/migrations/20261202230000_feat_com_02_saved_list_views/migration.sql`, `apps/api/src/app.module.ts`, `apps/api/src/body-parsers.ts`, `apps/api/test-manifest/630-saved-list-views.txt`, `docs/product-spec/contracts/openapi.yaml`, `packages/contracts/src/openapi.ts`, `packages/contracts/src/index.ts`, B1: `apps/web/src/features/warehouse-list/*`, `apps/web/src/app/settings/warehouses/page.tsx`, `apps/web/src/components/WarehouseManagementView.tsx` (server-list mode only), `apps/web/e2e/warehouse-list*.ts` (interaction specs, fixtures, harness), `apps/web/playwright.interactions.config.ts` (test match), `docs/product-spec/docs/00-control/TRACEABILITY.md`, `docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv`, this file |
| Reviewer | Codex, fresh cross-family review of the exact implementation head |
| Branch | `feat/feat-com-02-b6-user-views` |
| Base | `origin/main` `c2b8da3d3798ac63def3447068edfde206a23475` (A2), remerged with `origin/main` `7be1a01caed916ddc3b32013e8c2705d17454dde`; B4 based on `ce0f6a0c793a1ca666df2943a6733161bafe20f0` (`feat/feat-com-02-b4-users-list`) |
| Pull Request | A1 merged as #712 from `feat/feat-com-02-a1`. A3a merged as #737 from `feat/feat-com-02-a3`. B3 merged as #773 from `feat/feat-com-02-b3-branch-list`. A3b merged as #871 from `feat/feat-com-02-a3b-users-list`. B1 merged as #772 from `feat/feat-com-02-b1`. A2 merged as #808 from `feat/feat-com-02-a2`. B4 on `feat/feat-com-02-b4-users-list`: `[FEAT-COM-02] Slice B4: page, filter, search and sort the users screen through the A3b API`. |

## Business outcome

A shop user working through a long list reads one page at a time. They can narrow it with a supported filter and order it by a supported column. The page, its total and its order come from the server, within the user's tenant and scope. Later slices let the user save a named view, including column settings, and reopen it. [Catalog FEAT-COM-02](../docs/01-product/MASTER-FEATURE-CATALOG.md#2-shared-platform) · [Global interaction capabilities](../docs/03-ux/INFORMATION-ARCHITECTURE.md#global-interaction-capabilities)

## Source references

| Authority | Applies here |
| --- | --- |
| [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) | FEAT-COM-02: filter, sort, pagination, saved views and column settings. |
| [Information architecture](../docs/03-ux/INFORMATION-ARCHITECTURE.md) and [design rules](../docs/03-ux/DESIGN-SYSTEM-UX-RULES.md) | Search, filter, sort, pagination, saved views and column configuration on lists. Data table, saved view, filter bar. |
| [Internal API conventions](../docs/05-api-integrations/INTERNAL-API.md#api-conventions) | Session-derived tenant. Cursor or page pagination consistently per endpoint family. Canonical error envelope. |
| [Error, idempotency and retry](../docs/05-api-integrations/ERROR-IDEMPOTENCY-RETRY.md) | `VALIDATION_ERROR`; a GET is safely retryable. |
| [FEAT-WH-01](FEAT-WH-01.md) | Warehouse list, `warehouse_scopes` and the merchant boundary of the first consumer. |
| [Current implementation inventory](../evidence/CURRENT-IMPLEMENTATION-INVENTORY.md) | Lists were filtered and paged only on the client. No server query existed. |

No BR, SCR or UC ID is assigned to FEAT-COM-02. Decisions D1–D19 below fill the gap for the API. Slice A3b numbers its own decisions D13 to D16 in its section; references to those name Slice A3b.

## Decisions

Claude adopted these on 2026-12-02 under the Operator's standing delivery authorization. The Operator may override any of them before merge.

1. **D1 — First consumer: `GET /api/v1/warehouses`.** It returned every authorized row with no page, filter or sort. The table is small, already scoped by `warehouse_scopes` and indexed on `(merchant_id, status)`. One consumer proves the shared mechanism without touching the larger Users and Branches services.
2. **D2 — Page pagination with `page` and `limit`.** These match the Users and Support lists. Cursor paging stays with append-only streams such as notifications and activity. `page` is capped at 10000 to bound the offset.
3. **D3 — Paging only on request** (revised 2026-12-02 by the controller after review). Paging applies only when the client sends `page` or `limit`. Otherwise the response holds every authorized row in the previous order, with `meta.total`, `meta.page` 1 and `meta.limit` null, so the current screen keeps reaching every warehouse. When paging, `limit` defaults to 20 and is capped at 100. Slice B sends explicit paging.
4. **D4 — Fail closed on input.** Unknown, repeated or non-canonical parameters return 400 `VALIDATION_ERROR` with per-field errors. Values are never coerced. Validation runs after the session guard but before any actor or warehouse read. A client-supplied `merchant_id` is rejected as unknown.
5. **D5 — Sort.** `sort=<field>` ascending or `sort=-<field>` descending over a per-list allowlist (`name`, `code`, `created_at`). Every order ends with `id` ascending, so adjacent pages never repeat or skip a row. Without `sort` the previous order remains: default warehouse first, then oldest.
6. **D6 — Filter.** Exact match on an allowlisted enum (`status`: `active`, `inactive`). Rows and `meta.total` use one shared predicate of tenant, scope and filter, read in one repeatable-read transaction so they cannot disagree. A scope entry is a warehouse ID or code; only UUID-shaped entries are compared with the uuid `id` column, and every entry is compared with `code`.
7. **D7 — Errors.** A method-scoped filter adds `meta.correlation_id` matching the response header. Every 5xx and every non-HTTP failure becomes retryable 503 `SERVICE_UNAVAILABLE` without internals. A canonical 4xx passes through; any other 4xx body is normalized to the envelope. Other warehouse routes are unchanged.
8. **D8 — Saved views and column settings are server data.** They belong to the authenticated tenant, user and list key. Column visibility and order are part of the saved view. They need a new table and migration, so they start in Slice A2. A1 adds no migration.
9. **D9 — A3 splits by list** (Claude, 2026-12-02). A3a adopts the shared parser on `GET /api/v1/branches`; A3b does the Users list. Each list has its own guards, scope rule and tests, and one PR per list stays within the size budget. A3a does not depend on A2, so it is delivered first.
10. **D10 — Branch list compatibility** (Claude, 2026-12-02). The response keeps `data.branches` and `data.can_edit`. `meta` gains `total`, `page` and `limit`, as on warehouses. The status filter keeps its upper-case values `ACTIVE` and `INACTIVE`; lower-case values still fail. Sort fields are `name`, `code` and `created_at`; `phone` and `address` are not sortable. Unknown parameters, previously ignored, now return 400 (D4). The only caller, the branch settings screen, sends none.
11. **D11 — Branch scope match follows the branch detail** (Claude, 2026-12-02). `checkActorBranchScope` grants a branch when a store scope entry equals its ID or its code. The list used to compare UUID-shaped entries only with `id` (case-insensitively) and other entries only with `code`, so a UUID-shaped code was granted by the detail but not by the list. A3a compares canonical lower-case UUIDs with `id` and every entry with `code`, as on warehouses, so the list and the detail grant the same branches.
13. **D13 — Saved view routes (A2).** `GET` and `POST /api/v1/lists/:listKey/views`, `GET` (apply) and `DELETE /api/v1/lists/:listKey/views/:viewId`, behind `SessionGuard` and `RbacSeedGuard`. The tenant and user come only from the session. A view is the caller's own working state, so no extra grant is needed beyond reaching the list. Apply returns the view with `query_string` (one closed `SavedListViewApplied` schema) and never runs the list query itself.
14. **D14 — List registry.** `saved-view.policies.ts` maps a list key to its query policy and column allowlist in a `Map`, so prototype names never resolve. A2 initially registered `warehouses` and its table fields. A4 registers branches and users with their own list fields. An unknown key is 404 `RESOURCE_NOT_FOUND`. The migration CHECK holds the same keys.
15. **D15 — Validation.** The body has exactly `name`, `query` and `columns`. The name is NFC-normalized, 1–80 code points, with no leading or trailing whitespace, control character or lone surrogate. The contract bounds the wire value at 320 code points (80 × 4, the longest canonical decomposition of one code point), so a decomposed name is judged by its NFC length. `query` keeps only the list's own parameters as strings and reuses `parseListQuery`, so it is judged as the list route judges it. `columns` is a non-empty, unique, ordered subset of the allowlist. Field errors use server strings only; an unknown key is reported as `query` or `body`, never by its name.
16. **D16 — Ownership.** Every read and write filters by session `merchant_id` and `user_id`, `list_key` and `id`. A view of another user or shop, a malformed id and an unknown id are the same 404, and nothing changes. A session without a shop, a session bound to a shop other than the user's current one, or a `PLATFORM_ADMIN` gets 403 before any view read: the controller compares the session's own `merchant_id` with the resolved actor. An undecodable list key or view id (`%FF`) is rewritten to a fixed unknown value before routing (`saved-view-path-guard.ts`), so it passes the session checks and ends in the same 404 without being echoed.
17. **D17 — Writes.** Create and delete run in one transaction that first calls `lockAndAuthorizeActor`, which re-checks the session and locks the user row, so one user's writes are serialized. That makes the cap of 50 views per user and list exact. A duplicate name is 409 `CONFLICT`, also when caught as `P2002`. Reads take no locks, following `DraftsService.read`.
18. **D18 — Audit.** Create and delete each write one audit row in the same transaction, with `entity_type` `SavedListView` and only the correlation ID, list key and view ID. The name and query values stay out of the audit trail.
19. **D19 — Errors.** A catch-all filter writes the canonical envelope with `meta.correlation_id` and `Cache-Control: private, no-store` and adds no ETag. It rebuilds canonical errors from typed members only. A 401 `SESSION_INVALID` always carries `next_action: LOGIN`. 5xx and non-HTTP failures become retryable 503 with one structured log that names only the error class. A route-scoped body reader answers malformed, non-JSON or oversized (over 16 KiB) create bodies with the same envelope.

## Slice plan

| Slice | Scope | Acceptance IDs |
| --- | --- | --- |
| A1, merged | Shared list-query parser, ordering and metadata. `GET /api/v1/warehouses` gains `page`, `limit`, `sort` and `status`, with canonical errors. | AC-COM-02-01 through 06 |
| A2, this branch | Saved views API with migration: create, list, apply and delete views (filters, sort, limit, columns), owned per tenant, user and list. | 07 through 09 |
| A3a, merged | Adopt the shared parser on the Branches list, keeping its response shape (D9 to D11). | 10 (Branches) |
| A3b, merged | Adopt the shared parser on the Users list, keeping its response shape (Slice A3b decisions D13 to D16). | 10 (Users) |
| B1, merged | Warehouses settings screen drives page, filter and sort through the A1 API, with loading, empty, error and forbidden states (D17). | 11 |
| B2 | Saved view and column controls on the same screen, after A2. | 12 |
| B3, merged | Branches settings screen (SCR-WH-01 branches tab) drives page, status filter and sort through the A3a API, with loading, empty, error and forbidden states (D12). | 11 (Branches) |
| B4, this branch | Users settings screen (SCR-USR-01 members tab) drives explicit page/limit, sort, canonical role/status filters and bounded search through the A3b API, preserving single/bulk mutations and recovery states (D18.1–D18.5). | 11 (Users) |

## Slice B4 decisions

1. **D18.1 — Explicit paging, sort and canonical filters.** SCR-USR-01 members tab always sends `page` and `limit` (default 20; choices 10, 20, 50) to `GET /api/v1/users`, plus supported `sort` (`full_name`, `-full_name`, `email`, `-email`, `created_at`, `-created_at`; omitted for default newest-first), `role` (`OWNER`, `OPS_CSKH`, `ACCOUNTANT`, `WAREHOUSE`), `status` (`ACTIVE`, `SUSPENDED`, `DISABLED`, `PENDING_VERIFICATION`, `INVITED`) and trimmed `search` (at most 100 Unicode code points; longer fails closed client-side without sending a request). Legacy `STORE_MANAGER` is removed from the role filter and edit role select and reconciled to canonical API roles and Vietnamese labels. Any filter, sort, search or page-size change resets to page 1.
2. **D18.2 — Server rows, server total and strict decoding.** Rows are rendered directly from the server answer (no page-local filtering). The tab badge, toolbar count and pager display `meta.total`. `readUserPage` accepts only responses matching OpenAPI `ListUsersResponse` (`meta.correlation_id`, echoed `page`/`limit`, consistent `total`/`total_pages`, exact offset row count, and contract-valid `UserListItem` rows with UUIDs and RFC 3339 timestamps). Anything else fails closed to the error recovery state without showing server text. The pager caps at `MAX_PAGE` (10,000).
3. **D18.3 — Mutations, bulk selection and last-page clamp.** Single-user edit, suspend, activate (opening the confirmation modal on click), deactivate, MFA reset and COM-03 B1 bulk status actions stay intact. Changing page, limit, sort, role, status or search clears bulk selections via `bulk.clear()`. Committed single-user and bulk writes reload the current page and query (`reload(true)`). If a page past page 1 comes back empty (e.g. last item on the last page moved out), the hook clamps once per load to `pageCount(total, limit)` (page 1 when total is 0) and clears bulk selection; a second empty answer in the same load surfaces an error with retry. If a post-write reload fails or is denied, the notice preserves `"Thay đổi người dùng đã được lưu."` and offers `"Tải lại danh sách"`.
4. **D18.4 — Stale, denied and session-expired states.** Every new query aborts the prior request and drops superseded answers, including superseded 403s. Filter controls stay enabled during loading so operators can immediately supersede a slow request. A 403 on the current request locks the users list on the status line before the body arrives, closes any open user edit/status modal, hides bulk controls and pager, and stops further list requests until remount. A 401 distinguishes a switched-tab session (`Tài khoản đã thay đổi ở tab khác` + reload link without signing out the newer token) from an expired session (signs out and links to `/`).
5. **D18.5 — Fixture rendering.** Static `initialUsers`/`initialLoading`/`initialError`/`initialForbidden` props remain supported so `users-page-states.test.ts` and `user-scopes-states.test.ts` preserve their meaning.

## Slice A3b decisions

Claude adopted these on 2026-12-03 under the Operator's standing delivery authorization.

1. **D13 — Users list stays paged.** `GET /api/v1/users` was always paged (limit 20 when none was sent), so it keeps that instead of D3's unpaged fallback: `meta.limit` is always a number and `meta.total_pages` remains. The response shape (`data`, `meta.page`, `limit`, `total`, `total_pages`, `correlation_id`) is unchanged. Rows and `meta.total` share one predicate in one repeatable-read batch.
2. **D14 — Filters and sort.** `role` accepts `OWNER`, `OPS_CSKH`, `WAREHOUSE` and `ACCOUNTANT`; `status` accepts the published upper-case values `ACTIVE`, `SUSPENDED`, `DISABLED`, `PENDING_VERIFICATION` and `INVITED`, still matched case-insensitively against the stored value. `FINANCE` is dropped from the contract enum: it is not a stored role and used to fail with a server error; it is now a 400. Sort fields are `full_name`, `email` and `created_at`; without `sort` the newest user comes first, and every order ends with `id` ascending.
3. **D15 — Search stays and is checked.** The existing `search` parameter (case-insensitive match on name, email or phone) stays beside the shared parameters until FEAT-COM-01. It must be one string of at most 100 code points after trimming; blank is ignored as before; a repeated or longer value is a field error reported together with any shared-parameter errors. Because the limit applies after trimming, the OpenAPI parameter has no raw `maxLength` and its description states the after-trim limit, so every value the API accepts is schema-valid.
4. **D16 — Guards first, then input.** Session and permission checks (which read only the caller's own user row) run first: no or invalid session gives 401, a caller without `iam:manage_users` gives 403, and a session without a shop gets 403 before the query is parsed. All query parameters are then validated before any read of the users being listed: unknown, repeated or malformed parameters (previously coerced, such as `page=0` or `limit=500`) return one aggregated 400 `VALIDATION_ERROR`. This follows the repo-wide guards-first rule; the actor lookup is authorization, not a read of the listed users. The route uses `ListErrorFilter`, so errors carry `meta.correlation_id` and unexpected failures become 503. The users screen sends only `role`, `status` and `search`; its `STORE_MANAGER` role option, which matches no stored role and already failed, now gets a 400 instead of a server error.

## Slice B2 decisions

The warehouse list uses the A2 endpoints to load, save, apply and delete the signed-in user's views. A view restores the page, page size, sort, status filter and ordered visible fields. The screen renders those fields on each warehouse card while keeping the existing row actions. The default warehouse card remains available through the display reset button.

If a save fails, the name draft, list and column selection remain available. A deleted view disappears from the saved list and its currently applied settings remain on screen until the user changes them.

## Slice B3 decisions

Claude adopted these on 2026-12-03 under the Operator's standing delivery authorization.

1. **D12.1 — Explicit paging.** The branches screen always sends `page` and `limit` (default 20; choices 10, 20, 50), so it never relies on the unpaged fallback of D3/D10. A status tab, sort or page-size change returns to page 1. "Mặc định" sends no `sort` and keeps the server order (default branch first).
2. **D12.2 — Rows and rights as answered.** An answer is accepted only when `success` is true, `data.can_edit` is a boolean, `meta.correlation_id` is present, every row carries the Branch contract fields with valid types and status and UUID `id` and `merchant_id`, `meta.page` and `meta.limit` echo the request, `meta.total` is a non-negative integer and the row count matches the offset into that total (a full page before the last, the remainder on it, none past it). Rows are rebuilt from the contract fields only. Anything else is an error, never data. Edit controls follow `can_edit` from the latest accepted page and stay hidden until one arrives; an open create or edit form closes when an accepted page says `can_edit: false`, and its submit does nothing without edit rights. The header count is the server total. The client-side search and per-status counts are hidden because they could only see one page; free-text search stays with FEAT-COM-01. A new branch is proposed as default only when the unfiltered server total is 0.
3. **D12.3 — Stale and failed answers.** A new request aborts the previous one and an answer to an older request is dropped. A 403 on the current request locks the list in a dedicated forbidden state as soon as its status arrives, and no further list request is sent until the page is reopened; a 403 answering a superseded or aborted request is dropped. A 401, or a missing session, offers "Đăng nhập lại", which signs out and opens the login entry at `/`; no list request is sent without a session. Any other failure or malformed answer shows "Không tải được danh sách chi nhánh" with the correlation ID and "Thử lại"; server text is never shown.
4. **D12.4 — After a committed change.** Create, edit, set-default, activate and deactivate reload the current page with the same query. When a page after the first comes back empty, the screen moves to the new last page (page 1 when the total is 0), at most once per load. After that step, a page-1 answer with `total: 0` is the normal empty state (nothing matches any more, which is true and needs no retry); any other answer that is still empty is an error with retry, and a page whose row count does not match its total and offset is rejected by the decoder. Pages are capped at the API maximum of 10,000. If the refresh after a committed change fails, the error says the change was saved ("Thay đổi chi nhánh đã được lưu.") and offers "Tải lại danh sách" instead of claiming nothing changed.
5. **D12.5 — Fixture rendering.** The page's `initial*` props (used only by the static unit test) still render the fixed list, so the FEAT-ORG-02 state tests keep their meaning.

## Slice B1 decisions

Claude adopted these on 2026-12-02 under the Operator's standing delivery authorization.

1. **D17.1 — Explicit paging.** The screen always sends `page` and `limit` (default 20; choices 10, 20, 50), so it never relies on the unpaged fallback of D3. A status filter, sort or page-size change returns to page 1. "Mặc định" sends no `sort` and keeps the server order (default warehouse first).
2. **D17.2 — Rows as answered.** Rows and the total are shown as the server returns them. An answer is accepted only when `success` is true, `meta.correlation_id` is present, `meta.page` and `meta.limit` echo the request, `meta.total` is a non-negative integer, the row count is exactly what the total puts on the requested page, and every row matches the `Warehouse` contract field by field (UUID ids, typed text, flags, enums and JSON objects); anything else is an error, never data, so an off-contract row cannot crash rendering. The pager never offers a page above the API maximum of 10,000 (`MAX_LIST_PAGE`) and says so when the total exceeds it. A new warehouse starts as the default only when the unfiltered list is empty; an empty filtered page says nothing about the shop. The client-side search and per-status counts are hidden on this screen because they could only see one page; free-text search stays with FEAT-COM-01.
3. **D17.3 — Stale and failed answers.** A new request aborts the previous one and an answer to an older or aborted request is dropped, a 403 included. A 403 to the current request replaces the list with a dedicated forbidden state as soon as its status line arrives, before the body, and stops further requests until the page is reopened. 401 signs the user out and links to the login entry (`/`); without a session no request is sent. Any other failure or malformed answer shows "Không tải được danh sách kho hàng" with the correlation ID and "Thử lại"; server text is never shown.
4. **D17.4 — After a committed change.** Create, edit, set-default, activate and deactivate reload the current page with the same query. When a page past the end comes back empty (consistent with its total), the screen moves to the new last page, page 1 when the total is zero; the target is always an earlier page, so this ends. If that refresh fails, the error keeps "Thay đổi kho hàng đã được lưu." and offers "Tải lại danh sách" instead of saying nothing changed.
5. **D17.5 — Fixture rendering.** The page's existing `initial*` props (used only by the static unit test) still render the fixed list, so the FEAT-WH-01 state tests keep their meaning.

## Out of scope for A1

Saved views, column settings, other lists, free-text search (FEAT-COM-01), cursor paging and any UI change.

## Out of scope for A2

The UI (Slice B), Users and Branches lists (A3), sharing views between users, default views, and renaming or updating a view.

## Acceptance matrix

| AC/Test ID | Scenario | Expected result | Evidence required |
| --- | --- | --- | --- |
| AC-COM-02-01 | A1. An owner requests `page` and `limit` across a list of five warehouses. | Each page holds at most `limit` rows. Pages are disjoint and together hold every row. `meta` returns page, limit and the total across all pages. | unit + integration, HTTP + PostgreSQL |
| AC-COM-02-02 | A1. A caller sends neither page nor limit. | Every authorized row is returned in the previous order. `meta` has the total, page 1 and limit null. Paging with only page uses limit 20. | unit + integration |
| AC-COM-02-03 | A1. Page or limit is zero, fractional, too large or repeated; sort or filter is unsupported; an unknown key such as merchant_id is sent. | 400 `VALIDATION_ERROR` with per-field errors and `meta.correlation_id` matching the header. No data. No actor or warehouse read happens. | unit + integration, table-driven |
| AC-COM-02-04 | A1. A caller filters by status. | Only matching rows are returned. `meta.total` counts matching rows only. | unit + integration |
| AC-COM-02-05 | A1. A caller sorts by name in both directions; two rows share a name. | Rows follow the requested direction. Tied rows follow id ascending, so a one-row page walk visits each row once. | unit + integration |
| AC-COM-02-06 | A1. Another tenant holds similar rows; users scoped by ID, by code only, or with no scope list. | Foreign rows never appear in rows or totals. A scoped user sees and counts only assigned rows, also when scoped by a non-UUID code. No scope gives an empty page with total 0. | unit + integration |
| AC-COM-02-07 | A2. A user saves a named view of filters, sort, limit and visible columns for a list. | The view is stored for that tenant, user and list. An invalid view is rejected by that list's policy. | integration |
| AC-COM-02-08 | A2. A user lists, applies and deletes own views; another user or tenant targets them. | The owner manages the views. Others get 404 and change nothing. | integration |
| AC-COM-02-09 | A2. A stored view names a field no longer in the list policy. | Applying it returns a canonical validation error. No query uses the stale field. | unit |
| AC-COM-02-10 | A3a (Branches), A3b (Users). The list receives the shared parameters. | Same paging, filter, sort, scope and error behavior. Existing response fields remain. | unit + integration, HTTP + PostgreSQL |
| AC-COM-02-11 | B1 (warehouses), B3 (branches), B4 (users). A user pages, filters, searches and sorts the screen. | Each control issues an API request. The table shows server rows and totals with loading, empty, error and forbidden states. | Six Chromium tests passed against the local API and PostgreSQL. [AC-11 live evidence](#ac-11-live-browser-evidence). B4: unit (`apps/web/src/tests/user-list-query.test.ts`) + browser + stubbed OpenAPI-checked transport (`apps/web/e2e/user-list.interactions.spec.ts`, 5 passed with `--workers=1`) + production Next `/settings/users` 1440×900 / 390×844 screenshots. B3: browser + stubbed API (`apps/web/e2e/branch-list.interactions.spec.ts`, `branch-list-recovery.interactions.spec.ts`). B1: browser + stubbed API (`apps/web/e2e/warehouse-list.interactions.spec.ts`, `warehouse-list-recovery.interactions.spec.ts`) |
| AC-COM-02-12 | B. A user saves a view with hidden columns, reloads and reapplies it. | The same rows and columns return. A save failure is visible and nothing is lost. | e2e, browser + API |

## Constitution check

- [x] Tenant scope: the predicate starts from the session merchant. A client `merchant_id` is an unknown parameter.
- [x] RBAC and scope: the existing guards and `warehouse_scopes` rule apply to rows and totals.
- [x] Sensitive data: error details name only the parameter. Response rows are the existing warehouse DTO.
- [x] No money or carrier operation.
- [x] RED before GREEN on the unit rows. The HTTP rows run in the isolated database gate.

## WHERE (key files)

- `apps/web/src/features/user-list/user-list-query.ts` — B4 explicit query path, canonical role/status/sort options (reconciling legacy `STORE_MANAGER`), Unicode code-point search check and strict OpenAPI `ListUsersResponse` decoder. `useUserList.ts` — abort/stale drop, status-line 403 lock, 401 switched/expired handling, once-per-load last-page clamp and post-write reload mark. `UserListPager.tsx`, `UserListStatePanels.tsx` — pager and error/forbidden recovery panels. `apps/web/src/components/UserManagementTab.tsx` — SCR-USR-01 members tab server-list wiring and bulk selection clearing. `apps/web/e2e/user-list-fixtures.ts`, `apps/web/e2e/user-list.interactions.spec.ts` — stubbed OpenAPI-checked Playwright suite.
- `apps/web/src/features/branch-list/useBranchList.ts` — B3 request, abort and stale drop, 403 lock on the status line, last-page step. `branch-list-query.ts` — query path and strict answer check. `BranchListPanel.tsx`, `BranchListPager.tsx` — states and controls. `apps/web/e2e/branch-list-harness.ts` — shared stubbed harness for both branch-list suites.
- `apps/web/src/features/warehouse-list/useWarehouseList.ts` — B1 request, stale drop, 403 lock, last-page step, saved-change mark. `list-query.ts` — query path, closed-schema answer check, page cap. `WarehouseListPanel.tsx`, `WarehouseListPager.tsx` — states and controls.

- `apps/api/src/lists/list-query.ts:51` — shared parser, ordering and metadata.
- `apps/api/src/lists/list-error.filter.ts:29` — envelope with `meta.correlation_id`.
- `apps/api/src/warehouses/warehouse-list.policy.ts:8` — first list policy; `:33` scope match.
- `apps/api/src/warehouses/warehouses.service.ts:138` — `listWarehouses` shared predicate and snapshot.
- `apps/api/src/warehouses/warehouses.controller.ts:53` — validation before actor and warehouse reads.
- `apps/api/src/branches/branch-list.policy.ts:9` — A3a branch list policy; `:35` scope match (D11).
- `apps/api/src/branches/branches.service.ts:150` — `listBranches` shared predicate and snapshot.
- `apps/api/src/branches/branches.controller.ts:108` — validation before actor and branch reads, `ListErrorFilter`.
- `apps/api/src/lists/saved-view.policies.ts:16` — A2 list registry; `:45` unknown key 404.
- `apps/api/src/lists/saved-view-input.ts:101` — create body validation; `:129` apply re-validation (AC-09).
- `apps/api/src/lists/saved-views.service.ts:44` — owner scope; `:68` apply; `:79` create; `:104` delete.
- `apps/api/src/lists/saved-views.controller.ts:42` — the four routes; `:61` session shop must equal the actor's (D16).
- `apps/api/src/lists/saved-view-path-guard.ts:27` — undecodable list key or view id to the canonical 404 (D16, D19).
- `apps/api/src/lists/saved-views.filter.ts:52` — canonical error envelope.
- `apps/api/src/lists/saved-view-body-parser.ts:43` — route-scoped create body reader.
- `prisma/migrations/20261202230000_feat_com_02_saved_list_views/migration.sql:1` — `saved_list_views` table.
- `apps/api/src/users/user-list.policy.ts` — A3b users list policy, `search` check and shared predicate (Slice A3b D13 to D15).
- `apps/api/src/users/users.controller.ts` `listUsers` — after the guards, shopless 403, then validation before any read of the listed users (Slice A3b D16).
- `apps/api/src/users/users.service.ts` `listUsers` — rows and total in one repeatable-read batch.

### Slice A4 — Saved views for branches and users

Extend the existing A2 API, preserving its personal ownership and tenant checks. A4 registers `branches` and `users` using their canonical list query rules. The users policy delegates search validation to A3b and preserves the search in its canonical URL. Each domain accepts only display column keys defined for that domain. The branch routes admit the same branch read permissions as the operational list. Users routes require `iam:manage_users`. These checks use a merchant-pinned actor read before accessing the personal view. The warehouse checks and existing saved views are preserved.

The migration replaces the saved-list-view check in one transaction. It retains name and JSON constraints and adds the two new list keys. No saved data is rewritten. This slice touches the saved-view list module and tests, migration, API contract and this Work Item, traceability and register. The existing warehouse UI continues to use its original endpoint. Branch and users views are wired in a separate UI slice.

Accepted in native PostgreSQL 16: create, apply and delete in both new domains, check cross-list and cross-tenant 404s, deny all users view actions without the role grant, and preserve the existing warehouse suite. Unit RED returned 404 for both newly registered lists before the registry changed. Eleven unit tests and four PostgreSQL HTTP tests passed afterward.

### Slice B5 — Personal views and fields for branches

The branches panel shares the saved-view controls and response decoder with warehouses. Applying a personal view replaces the branch query and shows its ordered field list on each card. The view controls use the branch list key and its existing paging, status and sort values. Reset restores the original card, and branch history and write controls stay available under the normal permissions. A saved view for another list, an invalid query or an unknown column leaves the current view unchanged.

The first Chromium check failed because the branch view controls were absent. Thirty-seven serial Chromium cases passed afterward, including branch view round-trip, rejection of the wrong list, and existing warehouse cases. UI audit, lint, typecheck and the production build passed. Production screenshots at 1440 and 390 with synthetic responses were inspected for browser errors and horizontal overflow, with neither observed.

### Slice B6 — Personal views and columns for users

Members can save the current role, status, submitted search, sort and ordered columns. Applying a view restores its query and clears the bulk selection through the user list controller. Reset restores the default columns, including the combined name and email cell. Selection and authorized row actions remain available in either layout. Views returned for another domain or with an invalid query or column are rejected before changing the current view.

The first Chromium test failed because the users view controls were absent. Twenty-two serial Chromium cases passed after implementation, including applying the ordered columns and query, clearing selection, rejecting invalid columns, and the list, bulk actions and MFA regressions. UI audit, lint, typecheck and the production build passed. The 1440 and 390 screenshots of the production build with synthetic responses were inspected. The page stayed within the viewport and the existing table retained horizontal scrolling on mobile.

## Verify & RED

### Slice B2

Run `bun run test:a11y --workers=1 warehouse-saved-views warehouse-list` from `apps/web`. The browser covers saving warehouse filters and columns, applying them after a reload, deleting the saved view and preserving the draft when a save fails. The routed browser fixtures use the A2 wire shape. Run `bun test src/lists/saved-views.supertest.spec.ts` from `apps/api` against isolated PostgreSQL to verify persistence and owner scoping. Inspect the production warehouse route at desktop 1440 and mobile 390 with the saved view applied.

### Slice B4

From `apps/web` with Bun on native Windows:
- Unit tests (`bun test ./apps/web/src/tests/user-list-query.test.ts`): 5/5 passed (explicit `page`/`limit` and supported query params, `STORE_MANAGER` reconciliation, Unicode code-point search bound, strict OpenAPI `ListUsersResponse` decoder rejections, `MAX_PAGE` cap). Full web unit suite (`bun run --cwd apps/web test`): 139/139 files passed including `users-page-states.test.ts`, `user-scopes-states.test.ts` and `user-bulk-status.test.ts`.
- Native Chromium Playwright interactions (`bun run --cwd apps/web test:interactions -- e2e/user-list.interactions.spec.ts --workers=1`): 5/5 passed (explicit paging + server total + keyboard nav + pager axe-core 0 violations + canonical roles; role/status/sort/limit/search + >100 code-point client guard + bulk selection clear on filter change; post-write single/bulk reload preserving view + bulk selection clear on paging + deleted/emptied last-page clamp; stale answer drop + malformed/503 recovery + failed post-write reload keeping saved notice; superseded 403 drop + status-line 403 lock closing edit modal + 401 switched-session vs sign-out). Causal RED observed during development: disabling `user-role-filter` during in-flight loading blocked superseding a held request, failing tests 4 and 5 until filter controls stayed enabled during loading.
- UI audit (`bun C:/ShipDeWorker/npm/ui-audit.mjs . HEAD`): PASS (5 changed web/ui files, 0 UI craft issues, style-money guard 677 findings / 0 violations). `test:a11y` and `test:visual` PASS.
- Production screen verification (`next build` + `next start` `/settings/users` with synthetic OpenAPI transport): Desktop `1440x900` and Mobile `390x844` captured and visually inspected — both rendered `Trang 1/3 · 45 nhân sự`, `user-count` `45`, `overflowX=0`, `unlabeledInMain=0`, `axePagerViolations=0`, and zero console/page errors.

### Slice B3

From `apps/web`: `pnpm.cmd test:interactions --workers=1` (9 branch-list tests over an esbuild bundle of the real page with stubbed routes; each fails on console or page errors, foreign requests and undeclared HTTP errors). RED, each with one change reverted on this head: without `page` and `limit` in the request, 8 of 9 failed; without the abort and the request sequence, the commit-while-loading test failed (`Trang 2/3 · 45 chi nhánh` instead of 44; with only the abort removed the sequence still drops the stale answer); without the move to the last page, the reload test failed; with the row status check removed, the malformed-answer test failed; without the 403 branch, the forbidden test failed. All 9 pass on this head, with the other 33 interaction tests. `branches-page-states.test.ts` still passes on the fixture props (D12.5).

Round 1 review repair (`branch-list-recovery.interactions.spec.ts`, 9 tests; the 401 test moved there; shared harness in `branch-list-harness.ts`). RED, each with one fix reverted: without the form close and submit guard, the open edit form came back after a read-only answer; without the once-per-load step guard, a shrinking list never showed the error; without the UUID and correlation ID checks, the malformed answers rendered; with the sign-in link pointing elsewhere, the URL stayed on `/settings/branches`; without the after-write mark, the refresh error lacked "Thay đổi chi nhánh đã được lưu."; with the header on `branches.length`, page 3 showed `5 chi nhánh`; without the offset row-count check, page 2 rendered rows for a total of 20; without the total-0 step, page 2 of an emptied list stayed; without the 10,000 cap, the pager showed `Trang 1/12500`. All pass on the repaired head: 50 interaction tests (branch list 17 + others 33), 0 failed, 0 skipped. The superseded-403 guard has no deterministic stubbed test: a superseded request is aborted before its stubbed reply can arrive.

### Slice B1

From `apps/web`: `pnpm.cmd test:interactions --workers=1` (8 warehouse-list tests over an esbuild bundle of the real page with stubbed routes; each fails on console or page errors, foreign requests and undeclared HTTP errors). RED, each with one change reverted on this head: without `page` and `limit` in the request, 5 of 8 failed; without the move to the last page, the reload test failed with `Trang 3/2 · 40 kho`; without abort and the request sequence, the stale-answer test failed (`Expected: 0, Received: 1`). All 8 pass on this head.

Round-1 repair (Codex 1 P0 + 7 P1): `warehouse-list-recovery.interactions.spec.ts` adds 9 tests (off-contract row and envelope, row count against total, zero total on page 2, superseded 403, 403 status-line lock, 401 sign-out, failed refresh after a write, page cap, default preselect on a filtered empty list); fixtures and harness moved to `warehouse-list-fixtures.ts` and `warehouse-list-harness.ts`. RED: with the production files of `921afa11` restored and the new tests kept, all 9 failed; with only the `success`/`correlation_id` checks removed, the off-contract test failed. GREEN: `test:interactions --workers=1` 49 passed, 0 failed, 0 skipped.

### Slice A1

From `apps/api` (`pnpm.cmd` on Windows):

```powershell
pnpm exec tsx --tsconfig tsconfig.json --test src/lists/list-query.unit.spec.ts
```

With the warehouse service and controller reverted to the base and the new files present, `list-query.unit.spec.ts` failed 3 of 4 tests: 01/04/05 (no count, page or sort arguments), 06 (no page metadata) and 03 (no validation, so no rejection). AC-02 passed because it exercises only the new parser. All 4 pass on this head. The existing `warehouses.unit.spec.ts` still passes 34 of 34; its mock now accepts the batch `$transaction` and uses a UUID-shaped warehouse ID, as the database does.

A3a: with `branches.service.ts` and `branches.controller.ts` reverted to the base and the new files present, `src/lists/branch-list.unit.spec.ts` failed 4 of 4 (no shared predicate, count or page metadata, no empty-scope short cut, no validation before the actor read). All 4 pass on this head. `branches.unit.spec.ts` passes 48 of 48: its controller calls drop the removed `status` argument, its list calls pass a parsed query, its mock accepts the batch `$transaction` and counts with the list predicate, and Finding 8 now asserts that the shared parser rejects the invalid status. `branch-list.supertest.spec.ts` is written for the isolated database gate and was not run locally.

A3a CI fix (job 143571899187): RED in CI, where "omitted parameters keep the previous branch response" got branch 3 and the UUID-coded branch in swapped order. The API order is deterministic and is the D5 order: default first, then `created_at` ascending, then `id`. The fixtures were created one after another without an explicit `created_at`, so two rows could share a millisecond and fall back to their random UUIDs. The fixtures in both list Supertests now get distinct `created_at` values, one second apart in creation order. The warehouse fallback test had the same latent race. GREEN cannot be shown locally because the Supertests need the isolated database. The expected order is now fixed by the fixture data, not by timing.

A3b: with `users.service.ts` and `users.controller.ts` reverted to the base and the new files present, `src/lists/user-list.unit.spec.ts` failed 3 of 4 (no shared order or repeatable-read batch, no shopless 403 or validation before the read); the parser test passed because it exercises only the new policy. All 4 pass on this head. `users.unit.spec.ts` passes with its list calls on a parsed query and its mock accepting the batch `$transaction`. `user-list.supertest.spec.ts` is written and type-checked for the isolated database gate and was not run locally.

A3b round 1 Codex review: CHANGES_REQUIRED (head `9b630e7c`). (1) D16 said "validation before any user read" while `PermissionsGuard` reads the caller's own user row first; per the guards-first rule the order is kept and D16 now states it precisely. A new Supertest through the real guards proves no session gives 401, an `OPS_CSKH` caller gives 403, and then `page=0&limit=500&sort=phone` gives one 400 naming `limit`, `page` and `sort`, with `UsersService.listUsers` never called before a valid query (type-checked locally; runs in the isolated database gate). (2) The OpenAPI `search` parameter had `maxLength: 100` on the raw value, rejecting values D15 accepts (a leading space plus 100 letters); the raw `maxLength` is removed and the description states the after-trim limit. RED: the new unit test `the published search schema admits every value the parser accepts` failed on `9b630e7c` (`maxLength` present); GREEN on the repaired head, 5 of 5. Round 2: pending.

## Verification commands

From `apps/api`:

```powershell
pnpm.cmd exec tsx --tsconfig tsconfig.json --test src/lists/list-query.unit.spec.ts
pnpm.cmd exec tsx --tsconfig tsconfig.json --test src/warehouses/warehouses.unit.spec.ts
pnpm.cmd exec tsx --tsconfig tsconfig.json --test src/lists/warehouse-list.supertest.spec.ts
pnpm.cmd exec tsx --tsconfig tsconfig.json --test src/lists/saved-views.unit.spec.ts
pnpm.cmd exec tsx --tsconfig tsconfig.json --test src/lists/saved-views-scope.unit.spec.ts
pnpm.cmd exec tsx --tsconfig tsconfig.json --test src/lists/saved-views.supertest.spec.ts
pnpm.cmd exec tsx --tsconfig tsconfig.json --test src/lists/branch-list.unit.spec.ts src/branches/branches.unit.spec.ts
pnpm.cmd exec tsx --tsconfig tsconfig.json --test src/lists/branch-list.supertest.spec.ts
pnpm.cmd exec tsx --tsconfig tsconfig.json --test src/lists/user-list.unit.spec.ts src/users/users.unit.spec.ts
pnpm.cmd exec tsx --tsconfig tsconfig.json --test src/lists/user-list.supertest.spec.ts
```

The supertest commands need an injected `DATABASE_URL` with migrations applied. From the repository root:

```powershell
pnpm.cmd format:check
pnpm.cmd lint
pnpm.cmd typecheck
pnpm.cmd contract:check
python docs/product-spec/scripts/validate_docs.py
pnpm.cmd test:specs
git diff --check origin/main...HEAD
```

## A2 writer receipt

RED: with `saved-view-input.ts` replaced by a pass-through stub (no validation, no re-validation), `saved-views.unit.spec.ts` failed 4 of 6: both AC-07 tests, AC-08 (no `query_string`) and AC-09 (stale field accepted). The list-key 404 and filter tests passed, as those files were unchanged. GREEN: all 6 pass on this head, with the 4 `list-query.unit.spec.ts` tests (10 of 10).

Verify on this head: `prisma validate` (with a placeholder `DATABASE_URL`, no connection) valid; `format:check`, API `lint`, API `typecheck` and `contract:check` clean; the two new specs type-check with a temporary tsconfig that includes specs (no errors in the new files); `validate_docs.py`, `validate-work-item.js --strict` and `git diff --check` pass. `saved-views.supertest.spec.ts` (HTTP + PostgreSQL) is written but not run locally: it needs the isolated database gate.

## A2 review round 1

Codex found four P1s on `59d16797`; all fixed.

1. `SavedListViewApplied` was `allOf` a closed `SavedListView` plus `query_string`, so every apply response failed validation. It is now one closed object with all seven fields. Evidence: an ajv check of `SavedListViewApplyResponse` rejected a real apply body before the fix and accepts it after; extra or missing keys are still rejected. Contracts regenerated.
2. A shopless session (`merchant_id` null) of a user later assigned to a shop passed, because `resolveActorFromSession` skips the comparison when the session has no shop. The controller now requires the session's `merchant_id` to equal the actor's before any view call (D16); `rbac.service.ts` is unchanged. RED: `saved-views-scope.unit.spec.ts` got 200 for a null, empty or other-shop session; GREEN: 403 on all four routes with no service call.
3. `%FF` in a path segment threw Express's own 400 that quotes the value. `origin/main` has no shared handler for this: Express decodes every `:param` in `decodeParam` (`router@2.2.0` `lib/layer.js:219-233`), so for example the shipped `GET /api/v1/policies/claims/:id` (`claim-policies.controller.ts:73`) gives the same 400 for `%FF`. This slice promises the canonical 404, so `saved-view-path-guard.ts` rewrites an undecodable list key or view id on these routes to a fixed unknown value before routing. RED: the in-memory Express 5 router returned `URIError: Failed to decode param '%FF'`; GREEN: the routes get `invalid` and answer 404 after the session checks. The supertest adds `GET …/views/%FF` as 404 with no echo.
4. The contract's `maxLength: 80` applied to the wire value, so a decomposed name of 80 NFC characters broke the contract while the API accepted it. The wire bound is now 320 code points (80 × 4) with the NFC rule described; D15 records it. Evidence: the ajv check rejected 240 decomposed code points before and accepts them after; a unit case shows the API stores 80 NFC code points.

Verify on the round-1 head: API typecheck, lint, `format:check`, `contract:generate` and `contract:check` (102 endpoints), unit specs 13/13 (saved views, scope, list query), new specs type-checked, `prisma validate`, `validate_docs.py` and `git diff --check` pass. The supertest is not run locally.

## A2 review round 2

Codex found one P1 on `bfc4e038`; fixed.

1. Each handler resolved the list key before the shop-session check, so a session with no shop sending `GET /api/v1/lists/%FF/views` got 404 `RESOURCE_NOT_FOUND` instead of the 403 D16 requires. All four handlers now check the session and shop first, then the list key, then the view id, then the body. RED: a new case in `saved-views-scope.unit.spec.ts` (null or other-shop session, unknown list key, view id and body, all four routes) got 404 instead of 403. GREEN: 403 on all four routes with no service call.

Verify on the round-2 head: API typecheck, lint, `format:check`, `contract:check` (102 endpoints), unit specs 14/14 (saved views, scope, list query), `validate_docs.py` and `git diff --check` pass. The supertest is not run locally.

## Residual limitations

An unpaged request still returns every authorized warehouse, as before; Slices B1 and B3 move the warehouses and branches screens to explicit paging. After A3a the branch list behaves the same way. The saved-view API stores queries and columns as JSON with shape and list-key checks in the database. Slice B2 adds the saved-view and column controls to the warehouse screen. A3b gives the users list the shared parameters, and Slice B4 moves SCR-USR-01 to explicit paging, sort, canonical role/status filters (reconciling legacy `STORE_MANAGER`), bounded search and recovery states while preserving single/multi-user mutations. B1, B3 and B4 have both stubbed interaction coverage and live browser/API evidence for AC-11. Warehouses and branches hide free-text search until FEAT-COM-01.

### AC-11 live browser evidence

On 2026-12-05, all six Chromium cases passed on native Windows. Each settings page traversed 200 authorized rows in four pages of 50. The tests compared the outgoing query, HTTP 200 response IDs and total, rendered identities and names, and pager count with independently seeded expectations. All three exercised status, sort, loading, empty results and retry after an offline refresh. Users also exercised role and text search. Foreign-shop rows and same-shop locations outside the actor’s ID/code scopes were excluded. On each list, an authenticated denial returned 403 and hid rows and pagination. A request without a bearer token returned 401 and exposed no rows or total. See the spec at `apps/web/e2e/live/scoped-lists.live.ts`.

The negative control temporarily granted the Branches fixture one extra code. The total assertion failed at 201 against the expected 200. With the original scope restored, `node node_modules/@playwright/test/cli.js test -c e2e/live/playwright.config.ts scoped-lists.live.ts --workers=1` from `apps/web` passed all six cases. The run used the built API, repository migrations on a disposable PostgreSQL 16 database, and the live harness’s device sessions and ownership check. Set `LIVE_E2E_DATABASE_URL` and `LIVE_E2E_RUN_ID` for a private local database whose comment is `shipde-live-e2e:<run-id>`. The list stack starts only the API and web server.

The ordinary web build reported existing Next page-prop type errors. The tested bundles came from `next build --webpack --experimental-build-mode compile` and ran under `next start`. The focused TypeScript check for the specs and their imports passed.

## Warehouse list URL verification

On `/settings/warehouses` the status filter, sort, page size and page now live in the address as `status`, `sort`, `limit` and `page`. Each change the user picks adds one history entry and returns to the first page, so reload, Back and Forward restore the controls and send the matching request. Defaults are left out of the address and unrelated parameters are kept. Every value is checked against the values the API accepts (limit 1 to 100, page up to the cap); anything else falls back to the default view. A stepped-back last page corrects the address in place. "Xóa bộ lọc" appears while the status, sort or page size differs from the default. Before the fix a reload returned to the default view. Three new Chromium cases in `warehouse-list.interactions.spec.ts` cover Back, Forward and clearing, one scoped request when opening a filtered address, and invalid values.

## Empty search feedback

On `/settings/users`, pressing "Tìm" with nothing typed used to do nothing. It now shows the polite hint "Nhập tên, email hoặc số điện thoại để tìm." and sends no list request. When a search is already applied, an empty search still clears it. The over-limit search error also marks the input `aria-invalid` and is tied to it through `aria-describedby`. `apps/web/e2e/user-list.interactions.spec.ts` covers empty and over-limit submissions, then confirms that a blank submission clears an applied search while preserving the other filters. Against the merged main UI before the fix, Chromium failed because the empty-search hint was missing. The focused case passed after the fix, along with nine unchanged staff and saved-view cases, typecheck, and targeted lint and format.

## Branch and warehouse list design follow-up (10 December)

D12.2 and D17.2 retain the server total. Both lists use a status select without counts, immediate sort and page-size filters, and removable chips. Saved columns and row actions carry through to the mobile cards. The correlation ID required by D12.3 and D17.3 is available under “Chi tiết kỹ thuật”.

AC-COM-02-11/12 verification passed across 258 web unit-test files and 99 Chromium cases (94 list and related interactions, 5 pickup form cases). Both lists passed axe and keyboard row-action checks at 1440px and 390px. Additional allowed paths under `apps/web/` are `src/components/LocationList.tsx`, `src/components/ui/FilterBar.tsx`, `src/features/shop-bulk-status/ShopBulkStatus.tsx`, `src/features/exports/WarehouseExportLauncher.tsx`, `src/app/settings/warehouses/pickup-error.ts`, `src/app/settings/warehouses/_tests/pickup.interactions.spec.ts`, `src/tests/{branches,warehouses}-page-states.test.ts`, `e2e/location-list-layout.ts`, `e2e/shop-bulk-status.interactions.spec.ts` and `e2e/warehouse-saved-views.interactions.spec.ts`.

### PR #1496 review follow-up

Branch create and edit map only the duplicate-code conflict to Vietnamese feedback on the code field, preserve the draft and keep the generic fallback for other write failures. The saved-view interaction tests verify ordered fixture values and omitted fields on desktop and at 390px, not just table headings. The warehouse fixture distinguishes creation from update dates. The branch-specific write mapping lives in `apps/web/src/features/branch-list/branch-mutation-error.ts`.

Verification: 16 targeted Chromium interaction tests, web typecheck and changed-file lint passed.
