# FEAT-ORG-02 — Branches

## Control

| Field           | Value |
| --------------- | ----- |
| Work Item ID    | `FEAT-ORG-02` |
| Feature ID      | `FEAT-ORG-02` |
| Status          | `MERGED` |
| Delivery order  | 16 |
| Dependencies    | `TASK-FOUND-04` (merged), `FEAT-AUTH-01` (merged), `FEAT-AUTH-06` (merged), `FEAT-RBAC-01` (merged), `FEAT-RBAC-02` (merged), `FEAT-ORG-01` (merged) |
| Assigned author | `GEMINI` |
| Risk            | `HIGH` |
| Risk domains    | `tenant isolation`, `database ownership`, `auth`, `audit` |
| Allowed paths   | `docs/product-spec/work-items/FEAT-ORG-02.md`, `docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv`, `docs/product-spec/contracts/openapi.yaml`, `packages/contracts/src/*`, `prisma/schema.prisma`, `prisma/migrations/*`, `apps/api/package.json`, `apps/api/src/app.module.ts`, `apps/api/src/branches/*`, `apps/web/src/components/BranchManagementView.tsx`, `apps/web/src/app/settings/branches/page.tsx`, `apps/web/src/tests/branches-page-states.test.ts`, `apps/web/package.json` |
| Difficulty | `L1` |
| Reuse Decision | `IN_REPO` |
| Reviewer        | Codex — fresh independent task |
| Branch          | `feat/feat-org-02-branches` |
| Pull Request    | Branch management [#461](https://github.com/vinh05092001/shipde-platform/pull/461), default-branch locking and test follow-up [#474](https://github.com/vinh05092001/shipde-platform/pull/474) |

## WHERE

`docs/product-spec/work-items/FEAT-ORG-02.md:9` records the delivery status and merged implementation for Branches. The existing register is authoritative for the delivery row.

## Verify & RED

Test not applicable: documentation-only correction. The register already says MERGED and GitHub records #461 and #474 at 9daaeaec114b31c74dbbe68dcceff41977f9f5d3 and 699da31b58ff87dbf846292eb57a36d739506aaa.

## Business outcome

A shop owner (`OWNER`) or authorized administrator (holding the `iam:shop_config` capability) can manage organizational branches / business units (CRUD, activate/deactivate, set default branch, address, contact phone, and code). Team members with scoped store permissions (`store_scopes` established in `FEAT-RBAC-02`) are restricted to viewing and operating within their assigned branches, while owners and wildcard users (`*`) have full visibility across all branches for operational routing and reporting scope. All mutations strictly enforce tenant isolation server-side, generate immutable audit trails (`BRANCH_CREATED`, `BRANCH_UPDATED`, `BRANCH_ACTIVATED`, `BRANCH_DEACTIVATED`), and return canonical API error structures.

## Source references

- `docs/product-spec/docs/01-product/MASTER-FEATURE-CATALOG.md` — `FEAT-ORG-02`: Branches ("CRUD, activate/deactivate and reporting scope").
- `docs/product-spec/docs/00-control/GLOSSARY.md` — Branch: "Business unit under a shop".
- `docs/product-spec/docs/02-business/RBAC-APPROVAL-MATRIX.md` — Capability "Shop configuration" (`iam:shop_config`): Owner has full action (`A`), Ops manager has scoped action (`S`), Finance has view (`V`), others denied (`–`). Rule: "Permission evaluation includes tenant, branch, warehouse and carrier-account scope".
- `docs/product-spec/docs/04-data/DOMAIN-MODEL-ERD.md` — Aggregates: `SHOP ||--o{ BRANCH : has`, `BRANCH ||--o{ WAREHOUSE : has`.
- `docs/product-spec/docs/04-data/DATA-DICTIONARY.md` — `Membership.scope_json` ("Branch/warehouse/carrier-account scope"), `User.store_scopes`.
- `docs/product-spec/docs/05-api-integrations/INTERNAL-API.md` — Section Resource groups: `/shops` ("Shop, branches and warehouses"), API conventions, canonical error envelopes.
- `docs/product-spec/work-items/FEAT-RBAC-02.md` — User store/branch scope model (`store_scopes`, wildcard `*`).
- `docs/product-spec/work-items/FEAT-ORG-01.md` — Organization shop profile, audit logging conventions, and RBAC guard integration.

## Preconditions and dependencies

- `TASK-FOUND-04` is merged, providing OpenAPI contract generation, test infrastructure, and baseline quality gates.
- `FEAT-AUTH-01` is merged, establishing the multi-tenant `merchants` baseline table, user credentials, and audit logging primitives.
- `FEAT-AUTH-06` is merged, providing `SessionGuard` and session resolution.
- `FEAT-RBAC-01` is merged, establishing dynamic roles, `PermissionsGuard`, `@RequirePermissions`, and canonical platform capability `iam:shop_config`.
- `FEAT-RBAC-02` is merged, establishing user `store_scopes` array (`String[]`), scope enforcement, and privilege ceiling checks.
- `FEAT-ORG-01` is merged, establishing shop profile management and audit log diff masking patterns.

## Author boundary

`GEMINI` is required because branch management introduces the `branches` database table, multi-tenant isolation, RBAC capability checks (`iam:shop_config`), user branch scope enforcement, immutable audit logging, and contract synchronization between OpenAPI and `@shipde/contracts`.

## In scope

1. `GET /api/v1/branches` (and `/branches`) — List branches for the authenticated tenant. Users with `OWNER` role or `*` in `store_scopes` see all tenant branches; users with restricted `store_scopes` see only assigned branches. Supports optional `status` filter query parameter (`ACTIVE` | `INACTIVE`).
2. `POST /api/v1/branches` (and `/branches`) — Create a new branch with `name`, `code`, `address`, `phone`, `is_default`, and `status`. Validates unique code per tenant, enforces single default branch, and writes `BRANCH_CREATED` to `audit_logs`.
3. `GET /api/v1/branches/:id` (and `/branches/:id`) — Retrieve branch details by ID with strict tenant scoping. If the user has restricted `store_scopes`, verifies that the requested branch is in their scope, otherwise returns 403 `FORBIDDEN`.
4. `PATCH /api/v1/branches/:id` (and `/branches/:id`) — Update branch fields (`name`, `code`, `address`, `phone`, `is_default`, `status`). Validates code uniqueness per tenant, maintains single default branch guarantee, and records `BRANCH_UPDATED` in `audit_logs`.
5. `POST /api/v1/branches/:id/activate` (and `/branches/:id/activate`) — Activate branch (`status = 'ACTIVE'`). Records `BRANCH_ACTIVATED` in `audit_logs`.
6. `POST /api/v1/branches/:id/deactivate` (and `/branches/:id/deactivate`) — Deactivate branch (`status = 'INACTIVE'`). Prevents deactivating a branch currently designated as `is_default: true` without designating another default branch first. Records `BRANCH_DEACTIVATED` in `audit_logs`.
7. `DELETE /api/v1/branches/:id` (and `/branches/:id`) — Delete branch. Rejects deletion if branch is the default branch or if referenced. Records `BRANCH_DELETED` in `audit_logs`.
8. Validation & Normalization rules:
   - Branch `name`: required, 2–255 characters.
   - Branch `code`: required, 2–64 characters, uppercase alphanumeric, hyphens, and underscores (`^[A-Za-z0-9_-]+$`). Automatically trimmed and normalized to uppercase.
   - Branch `address`: optional, max 1000 characters.
   - Branch `phone`: optional, normalized Vietnamese phone format (`^0[35789][0-9]{8}$` or `^\+84[35789][0-9]{8}$`).
   - Branch `status`: enum `'ACTIVE'` | `'INACTIVE'`, default `'ACTIVE'`.
   - Branch `is_default`: boolean, default `false`. Setting `true` resets any other branch in the merchant to `false` in a transaction.
9. RBAC & Access control:
   - Mutation endpoints (`POST`, `PATCH`, `activate`, `deactivate`, `DELETE`) require `iam:shop_config` capability via `PermissionsGuard` and `@RequirePermissions('iam:shop_config')`.
   - Read endpoints (`GET`) require `iam:shop_view` or `iam:shop_config`, resolved server-side from the permission registry. The registry grants `iam:shop_view` to the existing Owner, Ops and Finance system roles to preserve the approved view behavior. Role codes or names never grant read access independently; custom roles require an explicit capability grant.
   - Branch reporting/scope enforcement: Team members with restricted `store_scopes` are filtered to only their assigned branches in list responses and blocked with 403 `FORBIDDEN` when accessing branches outside their scope.
10. Immutable audit logging:
    - Every mutation writes to `audit_logs` capturing `merchant_id`, `user_id`, `actor`, `action`, `entity_type: 'branch'`, `entity_id`, before/after diffs with phone numbers masked, client IP hash, and correlation ID.
11. Persistence & Migration:
    - Creates `branches` table in `prisma/schema.prisma` with foreign key to `merchants` (`onDelete: Cascade`), unique index on `[merchant_id, code]`, and index on `[merchant_id, status]`.
12. Comprehensive automated tests:
    - Unit tests (`branches.unit.spec.ts`) validating DTOs, code normalization, phone validation, and scope filtering logic.
    - Supertest integration tests (`branches.supertest.spec.ts`) validating all endpoints, tenant isolation, RBAC checks, store scoping, audit logs, and canonical error cases.
13. Web UI Branches Settings screen (`SCR-WH-01` / `/settings/branches`):
    - Multi-branch listing grid, search input, status filtering tabs (`ALL`, `ACTIVE`, `INACTIVE`), and quick-switch settings navigation.
    - Create branch modal dialog and edit branch modal dialog with code uppercase normalization, default branch toggle, phone, address.
    - Set default branch action with atomic guarantee and protection against deactivating default branch.
    - Complete AGENTS.md state coverage: loading skeleton, empty state, inline validation error messages, server error banner with retry/recovery, forbidden banner for view-only/unauthorized roles, scoped access notification banner for restricted `store_scopes`, and success notification banners.
    - Automated UI state suite (`branches-page-states.test.ts`) covering all 8 AGENTS.md states.

## Out of scope

1. Warehouse inventory assignment per branch (`FEAT-WH-01`).
2. Carrier account routing assignment per branch (`FEAT-CAR-01`).
3. Order routing engine multi-branch fulfillment logic (`FEAT-ORD-01`).

## Business rules and edge cases

- `BR-BRANCH-01 — Tenant Scoping`: All branch operations are strictly isolated to the caller's authenticated `merchant_id`. Cross-tenant requests return 403 `FORBIDDEN` or 404 `BRANCH_NOT_FOUND`.
- `BR-BRANCH-02 — Unique Branch Code`: Branch `code` must be unique within each merchant tenant (case-insensitive). Duplicate code returns 409 `BRANCH_CODE_EXISTS`.
- `BR-BRANCH-03 — Default Branch Invariant`: At most one branch per merchant can have `is_default = true`. When a branch is set to `is_default = true`, all other branches in that merchant are atomically updated to `is_default = false`.
- Concurrent create/update requests lock the merchant row before reading the branch count, target branch or affected defaults. Scope checks and default mutations execute inside that same transaction, so a concurrent default change cannot introduce an unauthorized affected branch.
- `BR-BRANCH-04 — Default Branch Protection`: A default branch cannot be deactivated or deleted. Attempting to deactivate a default branch returns 400 `CANNOT_DEACTIVATE_DEFAULT_BRANCH`. Attempting to delete a default branch returns 400 `CANNOT_DELETE_DEFAULT_BRANCH`. Deactivate and delete operations acquire `lockMerchantBranches` and re-read the target branch inside the locked transaction, ensuring concurrent promotion to default cannot bypass default protection.
- `BR-BRANCH-05 — User Store Scoping`: Users with non-wildcard `store_scopes` (e.g. `['HCM-Q3']`) can only view and interact with branches whose ID or code is in their `store_scopes`. Attempting to access an unassigned branch returns 403 `FORBIDDEN`.
- `BR-BRANCH-06 — RBAC Authority`: Branch mutations require `iam:shop_config`. Users lacking this capability are rejected with 403 `FORBIDDEN`.
- `BR-BRANCH-07 — Immutable Audit Trail`: All branch lifecycle events (`BRANCH_CREATED`, `BRANCH_UPDATED`, `BRANCH_ACTIVATED`, `BRANCH_DEACTIVATED`, `BRANCH_DELETED`) generate immutable audit logs with masked sensitive fields (phone).
- `BR-BRANCH-08 — First Branch Default`: If a merchant has no existing branches, the first created branch automatically defaults to `is_default = true`.

## Acceptance matrix

| AC/Test ID | Scenario | Expected result | Evidence / Real test result |
|---|---|---|---|
| `AC-ORG-02-01` | Authenticated OWNER requests branch list (`GET /api/v1/branches`) | 200 OK with list of all tenant branches | PASS — Verified in `branches.supertest.spec.ts` (returns 200 with all tenant branches) |
| `AC-ORG-02-02` | User with restricted `store_scopes` lists branches | 200 OK with filtered list containing only assigned branches | PASS — Verified in `branches.supertest.spec.ts` & `branches.unit.spec.ts` (filtered strictly to assigned scopes) |
| `AC-ORG-02-03` | User with `iam:shop_config` creates new branch (`POST /api/v1/branches`) | 201 Created with branch data; `BRANCH_CREATED` recorded in `audit_logs` | PASS — Verified in `branches.supertest.spec.ts` (DB persistence and audit log confirmed) |
| `AC-ORG-02-04` | Attempt to create branch with duplicate code in same tenant | 409 `BRANCH_CODE_EXISTS` canonical error | PASS — Verified in `branches.supertest.spec.ts` & `branches.unit.spec.ts` (returns 409) |
| `AC-ORG-02-05` | Attempt to create branch with invalid data (empty name, invalid phone) | 400 `VALIDATION_ERROR` with field details | PASS — Verified in `branches.supertest.spec.ts` & `branches.unit.spec.ts` (returns 400 with field details) |
| `AC-ORG-02-06` | Update branch details (`PATCH /api/v1/branches/:id`) | 200 OK with updated branch; `BRANCH_UPDATED` recorded in `audit_logs` | PASS — Verified in `branches.supertest.spec.ts` (DB update and audit log confirmed) |
| `AC-ORG-02-07` | Setting a branch as `is_default = true` | 200 OK; previous default branch reset to `is_default = false` | PASS — Verified in `branches.supertest.spec.ts` (atomic single-default invariant preserved) |
| `AC-ORG-02-08` | Activate an inactive branch (`POST /api/v1/branches/:id/activate`) | 200 OK; status set to `ACTIVE`; `BRANCH_ACTIVATED` recorded in `audit_logs` | PASS — Verified in `branches.supertest.spec.ts` (status updated to ACTIVE, audit log written) |
| `AC-ORG-02-09` | Deactivate an active non-default branch (`POST /api/v1/branches/:id/deactivate`) | 200 OK; status set to `INACTIVE`; `BRANCH_DEACTIVATED` recorded in `audit_logs` | PASS — Verified in `branches.supertest.spec.ts` (status updated to INACTIVE, audit log written) |
| `AC-ORG-02-10` | Attempt to deactivate default branch | 400 `CANNOT_DEACTIVATE_DEFAULT_BRANCH` canonical error | PASS — Verified in `branches.supertest.spec.ts` & `branches.unit.spec.ts` (returns 400) |
| `AC-ORG-02-11` | Scoped user attempts to retrieve branch outside their `store_scopes` | 403 `FORBIDDEN` canonical error | PASS — Verified in `branches.supertest.spec.ts` & `branches.unit.spec.ts` (returns 403 FORBIDDEN) |
| `AC-ORG-02-12` | Cross-tenant request to get or update foreign branch | 404 `BRANCH_NOT_FOUND` / 403 `FORBIDDEN`; foreign branch unmodified | PASS — Verified in `branches.supertest.spec.ts` (returns 404, foreign branch unmodified) |
| `AC-ORG-02-13` | User lacking `iam:shop_config` attempts branch mutation | 403 `FORBIDDEN` canonical error | PASS — Verified in `branches.supertest.spec.ts` (WAREHOUSE role rejected with 403) |
| `AC-ORG-02-14` | Unauthenticated request to branch endpoints | 401 `UNAUTHORIZED` canonical error | PASS — Verified in `branches.supertest.spec.ts` (returns 401 UNAUTHORIZED) |
| `AC-ORG-02-15` | Audit logs capture diffs with masked phone numbers | Audit log verified; plaintext phone never logged | PASS — Verified in `branches.supertest.spec.ts` & `branches.unit.spec.ts` (phone masked e.g. 090****567) |
| `AC-ORG-02-16` | Route alias without `/api/v1` prefix (`GET /branches`, `POST /branches`) | 200 OK / 201 Created | PASS — Verified in `branches.supertest.spec.ts` (/branches returns 200) |
| `AC-ORG-02-17` | Loading state skeleton rendered during branch list fetch (`data-testid="branch-loading-state"`) | Skeleton loader displayed with pulse animation | PASS — Verified in `branches-page-states.test.ts` (renders loading skeleton) |
| `AC-ORG-02-18` | Empty state rendered when tenant has no branches (`data-testid="branch-empty-state"`) | Informative empty card displayed with CTA button to create first branch | PASS — Verified in `branches-page-states.test.ts` (renders empty state with CTA) |
| `AC-ORG-02-19` | Client/inline validation error messages for name, code, phone, address in modal form | Inline errors displayed under each invalid input field | PASS — Verified in `branches-page-states.test.ts` (validation errors rendered inline) |
| `AC-ORG-02-20` | Server error banner with retry/recovery control (`data-testid="branch-error-banner"`) | Error banner displayed with retry and dismiss buttons | PASS — Verified in `branches-page-states.test.ts` (error banner and retry action rendered) |
| `AC-ORG-02-21` | Forbidden banner rendered for unauthorized roles (`canEdit: false`) with mutation actions hidden | Warning banner displayed; create/edit/status toggle buttons suppressed | PASS — Verified in `branches-page-states.test.ts` (forbidden banner rendered, mutations hidden) |
| `AC-ORG-02-22` | Scoped store banner displayed for users with restricted `store_scopes` | Explanatory banner displayed listing assigned store scopes | PASS — Verified in `branches-page-states.test.ts` (scoped store notification verified) |
| `AC-ORG-02-23` | Success notification banner displayed upon create/update/activate/deactivate | Alert banner displayed with descriptive success text | PASS — Verified in `branches-page-states.test.ts` (success notification verified) |
| `AC-ORG-02-24` | Full page container and breadcrumb navigation at `/settings/branches` | Page container renders breadcrumbs, sibling settings tabs, and branch management view | PASS — Verified in `branches-page-states.test.ts` (full page container verified) |
| `AC-ORG-02-25` | Attempt to deactivate branch concurrently promoted to default before transaction lock (`POST /api/v1/branches/:id/deactivate`) | 400 `CANNOT_DEACTIVATE_DEFAULT_BRANCH` canonical error; status remains ACTIVE; zero audit logs recorded | PASS — Verified in `branches.unit.spec.ts` & `branches.supertest.spec.ts` (tenant lock acquired, inside-tx re-read rejects with 400) |
| `AC-ORG-02-26` | Attempt to delete branch concurrently promoted to default before transaction lock (`DELETE /api/v1/branches/:id`) | 400 `CANNOT_DELETE_DEFAULT_BRANCH` canonical error; branch remains intact in DB; zero audit logs recorded | PASS — Verified in `branches.unit.spec.ts` & `branches.supertest.spec.ts` (tenant lock acquired, inside-tx re-read rejects with 400) |
| `AC-ORG-02-27` | API test gate integration for branch test suites (`apps/api/package.json`) | `pnpm --filter @shipde/api test` executes branch unit and supertest test suites | PASS — Verified in `apps/api/package.json` (unit and supertest wired to test script) |

## Follow-up entry (2026-10-30) — API Test Gate & Atomic Default-Branch Invariant

### Context and Objectives

Follow-up fix in branch `fix/feat-org-02-gate-atomic` (PR #474) addressing two operational and concurrency guarantees:
1. **API Test Gate integration**: wire branch unit and supertest specifications to `apps/api/package.json` so CI test gates continuously execute branch test suites.
2. **Atomic Default-Branch Protection (`BR-BRANCH-04`)**: refactor `deactivateBranch` and `deleteBranch` in `BranchesService` to acquire tenant row locks and re-read the target branch inside the transaction to eliminate race conditions under concurrent default designation.

### Implementation Details

1. **API Test Gate Wiring (`apps/api/package.json`)**:
   - Added `tsx --tsconfig tsconfig.json --test src/branches/branches.unit.spec.ts && tsx --tsconfig tsconfig.json src/branches/branches.supertest.spec.ts` to `apps/api/package.json` `scripts.test`.
   - Guarantees that continuous integration runs the branch unit and supertest test suites automatically on the API test gate.

2. **Atomic Default-Branch Protection on Deactivate and Delete (`apps/api/src/branches/branches.service.ts`)**:
   - Refactored `deactivateBranch`: tenant row locking (`await this.lockMerchantBranches(tx, merchantId)`), target branch querying (`await tx.branch.findFirst(...)`), default-branch check (`if (existing.is_default) throw 400 CANNOT_DEACTIVATE_DEFAULT_BRANCH`), actor scope validation (`await this.checkActorBranchScope(...)`), status mutation (`status: 'INACTIVE'`), and audit logging (`BRANCH_DEACTIVATED`) execute inside a single atomic database transaction (`prisma.$transaction`).
   - Refactored `deleteBranch`: tenant row locking (`await this.lockMerchantBranches(tx, merchantId)`), target branch querying (`await tx.branch.findFirst(...)`), default-branch check (`if (existing.is_default) throw 400 CANNOT_DELETE_DEFAULT_BRANCH`), actor scope validation (`await this.checkActorBranchScope(...)`), record deletion, and audit logging (`BRANCH_DELETED`) execute inside a single atomic database transaction (`prisma.$transaction`).
   - Concurrency safety: if another transaction promotes the target branch to default before this transaction's lock is acquired, the inside-lock re-read detects `is_default: true` and aborts with canonical 400 (`CANNOT_DEACTIVATE_DEFAULT_BRANCH` or `CANNOT_DELETE_DEFAULT_BRANCH`), ensuring no invariant violation, partial database mutation, or spurious audit log occurs.

### Tests Added

1. **Unit Tests (`apps/api/src/branches/branches.unit.spec.ts`)**:
   - Added suite `Default branch atomic invariant on deactivate/delete`:
     - `deactivate takes tenant lock and re-reads default status inside transaction`: verifies `lockMerchantBranches` acquires `merchants ... FOR NO KEY UPDATE` and `findFirst` is executed inside the locked transaction.
     - `deactivate rejects a target branch concurrently made default before the transaction lock`: simulates concurrent promotion to default; asserts rejection with 400 `CANNOT_DEACTIVATE_DEFAULT_BRANCH`, target branch remains default and ACTIVE, and zero audit logs are created.
     - `delete takes tenant lock and re-reads default status inside transaction`: verifies `lockMerchantBranches` acquires tenant lock and `findFirst` is executed inside the locked transaction.
     - `delete rejects a target branch concurrently made default before the transaction lock`: simulates concurrent promotion to default; asserts rejection with 400 `CANNOT_DELETE_DEFAULT_BRANCH`, target branch remains intact, and zero audit logs are created.

2. **Integration / Concurrency Supertest Specs (`apps/api/src/branches/branches.supertest.spec.ts`)**:
   - Added real overlapping transaction specifications for `deactivate` and `delete` against database:
     - Sets up tenant with target non-default branch.
     - Simulates overlapping transaction that holds tenant lock and concurrently promotes target branch to default.
     - Executes pending `service.deactivateBranch` or `service.deleteBranch`.
     - Verifies pending call awaits lock, re-reads inside transaction, detects default designation, and rejects with 400 `CANNOT_DEACTIVATE_DEFAULT_BRANCH` or `CANNOT_DELETE_DEFAULT_BRANCH`.
     - Confirms target branch remains persisted in database with `is_default: true` and `status: 'ACTIVE'`, and zero audit logs are written for the rejected call.

### Acceptance Evidence

- `pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/branches/branches.unit.spec.ts` — PASSED (43/43 tests, 8 suites).
- `pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json src/branches/branches.supertest.spec.ts` — PASSED (concurrency checks verified; safe offline skip when local Postgres offline).
- `pnpm --filter @shipde/web exec tsx src/tests/branches-page-states.test.ts` — PASSED (14/14 UI states verified).
- `node scripts/ai/check-no-hardcode.mjs` — PASSED (0 raw instances, 0 new).
- `pnpm format:check` — PASSED.

## Verification commands

- `pnpm install --frozen-lockfile`
- `pnpm db:generate`
- `pnpm lint`
- `pnpm format:check`
- `pnpm typecheck`
- `pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/branches/branches.unit.spec.ts`
- `pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json src/branches/branches.supertest.spec.ts`
- `pnpm --filter @shipde/web exec tsx src/tests/branches-page-states.test.ts`
- `pnpm --filter @shipde/web test`
- `node scripts/ai/check-no-hardcode.mjs`
- `pnpm contract:check`

## Codex review record

| Review round | Commit | Verdict | Findings resolved |
|---|---|---|---|
| 1 | `9daaeaec` | PASS | Initial implementation of Branches API, persistence, migrations, tenant & store scopes, RBAC guards, audit logs, and Web UI settings screen (`SCR-WH-01` / `/settings/branches`) |
| 2 (Follow-up) | `86bd8ad5` | READY_FOR_CODEX | Wire branch unit & supertest suites to `apps/api/package.json` test gate; enforce atomic tenant locking (`lockMerchantBranches`) and inside-tx re-read in `deactivateBranch` and `deleteBranch` to protect `BR-BRANCH-04` default-branch invariant against concurrent promotion races |

## Residual limitations

- None. Full vertical slice complete: Backend API, DB persistence, migrations, tenant scoping, store scoping, RBAC guards, audit logs, contract synchronization, and Web UI settings screen (`SCR-WH-01` / `/settings/branches`) with full AGENTS.md states implemented and verified.

## Keyboard dialog verification

The branch create and edit dialog focuses the first available control, confines Tab and Shift+Tab to the open dialog, and restores the initiating control on Escape. A pending save keeps the dialog open. In Chromium the original build left focus outside on opening with Enter. The updated implementation passed both create and edit cases, including one held save. The branch state check, typecheck, targeted lint and UI audit passed.
