# FEAT-RBAC-01 — Roles and permissions

## Control

| Field           | Value |
| --------------- | ----- |
| Work Item ID    | `FEAT-RBAC-01` |
| Feature ID      | `FEAT-RBAC-01` |
| Status          | `MERGED` |
| Delivery order  | 13 |
| Difficulty      | `L2` |
| Reuse Decision  | `IN_REPO` |
| Dependencies    | `TASK-FOUND-04` (merged) |
| Assigned author | `GEMINI` |
| Risk            | `HIGH` |
| Risk domains    | `auth`, `security`, `tenant isolation`, `database ownership` |
| Allowed paths   | `prisma/schema.prisma`, `prisma/migrations/*`, `apps/api/src/rbac/*`, `apps/api/src/users/*`, `apps/api/src/app.module.ts`, `packages/contracts/src/index.ts`, `packages/contracts/src/openapi.ts`, `docs/product-spec/contracts/openapi.yaml`, `docs/product-spec/work-items/FEAT-RBAC-01.md`, `apps/web/src/components/UserManagementTab.tsx`, `apps/web/src/app/settings/roles/*`, `apps/api/package.json` (wires test scripts for API RBAC suites), `apps/web/package.json` (wires test scripts for web RBAC suites), `apps/web/src/tests/rbac-matrix-live.test.ts` (test harness proving live RBAC matrix resolution), `apps/web/src/tests/roles-page-states.test.ts` (test harness proving roles page UI state contract), `apps/web/e2e/roles-settings.interactions.spec.ts`, permission gate (09/12): `apps/web/e2e/roles-settings-gate.interactions.spec.ts` |
| Reviewer        | Codex — fresh independent task |
| Branch          | `feat/feat-rbac-01-roles-permissions` |
| Pull Request    | Pending |

## Business outcome

A shop owner or authorized administrator can view platform permissions, inspect default built-in system roles (`OWNER`, `OPS_CSKH`, `WAREHOUSE`, `ACCOUNTANT`, `FINANCE`), and define custom tenant roles with granular resource/action capabilities (such as PII unmasking, order rescue execution, and reconciliation maker-checker approvals). The system guarantees that permissions are authoritative server-side, non-owners cannot escalate their privileges, and immutable system roles cannot be corrupted.

## Source references

- `docs/product-spec/docs/01-product/MASTER-FEATURE-CATALOG.md` — `FEAT-RBAC-01`: Roles and permissions ("Default/custom roles with resource/action scopes").
- `docs/product-spec/docs/02-business/RBAC-APPROVAL-MATRIX.md` — Complete role-to-capability permissions matrix (20 defined capabilities across 9 roles; enforcement rules: "Backend is authoritative; hidden UI controls are insufficient", "A user cannot grant a permission they do not hold", "Permission evaluation includes tenant, branch, warehouse and carrier-account scope", "Sensitive export/action checks require a fresh session or step-up authentication").
- `docs/product-spec/docs/02-business/USE-CASES.md` — `UC-USR-01`: Invite and authorize a user (Rule: "cannot grant permissions the actor does not possess. Audit: role/scope change").
- `docs/product-spec/docs/04-data/DOMAIN-MODEL-ERD.md` — Identity and access aggregate: `User`, `Membership`, `Role`, `Permission`, `UserSession`.
- `docs/product-spec/docs/04-data/DATA-DICTIONARY.md` — Section "Tenant and user": `Membership.scope_json`, `User.role`.
- `docs/product-spec/docs/03-ux/INFORMATION-ARCHITECTURE.md` — `SCR-RBAC-01` (`/settings/roles`) and `SCR-USR-01` (`/settings/users`).
- `docs/product-spec/docs/03-ux/DESIGN-SYSTEM-UX-RULES.md` — Standard UI state contract (loading, empty, validation, error, forbidden, success, recovery).
- `docs/product-spec/docs/05-api-integrations/INTERNAL-API.md` — `/roles` and `/users` API boundaries and canonical error responses.
- `docs/product-spec/docs/06-architecture/SECURITY-NFR-OBSERVABILITY.md` — Least-privilege principle, immutable audit logs for role creation/mutation, protection against unauthorized privilege escalation.

## Preconditions and dependencies

- `TASK-FOUND-04` is merged, providing OpenAPI contract generation, test infrastructure, and quality gates.
- `FEAT-AUTH-01` is merged, providing base user identity and `RoleEnum`.
- `FEAT-USR-02` is authored, defining user-role assignment endpoints and lifecycle.

## Author boundary

`GEMINI` is required because role and permission management defines the security foundation of the multi-tenant platform, requiring database schema extensions for dynamic roles, guard interceptors for granular capability checks, and tamper-proof protection against privilege escalation.

## In scope

1. `GET /api/v1/permissions` — List all canonical platform capability permissions categorized by domain (IAM, Orders, Shipments, Reconciliation, Claims, Audit).
2. `GET /api/v1/roles` — List system built-in roles and tenant-created custom roles with their permission summaries.
3. `GET /api/v1/roles/:id` — Retrieve detailed role definition, including full capability permission list and count of assigned users.
4. `POST /api/v1/roles` — Create a custom role with a name, description, and selected capability permissions within caller's merchant tenant.
5. `PATCH /api/v1/roles/:id` — Update custom role name, description, and permission mappings. System roles (`is_system=true`) are read-only and reject modification with 403 `SYSTEM_ROLE_IMMUTABLE`.
6. `DELETE /api/v1/roles/:id` — Delete a custom role; rejected with 400 `ROLE_IN_USE` if any active user is currently assigned to the role.
7. Privilege Ceiling Enforcement: An actor cannot create or edit a role with permissions that the actor does not currently possess.
8. System Role Protection: System roles (`OWNER`, `OPS_CSKH`, `WAREHOUSE`, `ACCOUNTANT`, `FINANCE`) are pre-seeded and cannot be deleted or mutated.
9. Tenant Isolation: Custom roles are strictly scoped to `merchant_id`. Actors cannot view, modify, or delete roles belonging to another merchant.
10. UI integration in `SCR-RBAC-01` (`/settings/roles`) and the granular permissions matrix in `UserManagementTab` (`apps/web/src/components/UserManagementTab.tsx`).
11. Comprehensive integration tests verifying system role immutability, privilege escalation prevention, and deletion safeguards.

## Out of scope

- Specific branch and warehouse scope assignments to individual users (`FEAT-RBAC-02`).
- Carrier account permission profiles L0/L1/L2 (`FEAT-CAR-03`).
- Approval workflow editor for financial maker-checker thresholds (`FEAT-RATE-03`).
- Self-registration role defaults (`FEAT-AUTH-01`).

## Business rules and edge cases

- `BR-RBAC-01 — System Role Immutability`: Built-in system roles (`OWNER`, `OPS_CSKH`, `WAREHOUSE`, `ACCOUNTANT`, `FINANCE`) have `is_system=true`. Attempts to modify (`PATCH`) or delete (`DELETE`) a system role return 403 `SYSTEM_ROLE_IMMUTABLE`.
- `BR-RBAC-02 — Privilege Ceiling`: An actor cannot create or grant a role containing permissions that the actor does not possess. An attempt to include unauthorized permissions returns 403 `PRIVILEGE_ESCALATION_DENIED`.
- `BR-RBAC-03 — Role In-Use Safeguard`: Deleting a custom role requires that no active user in the merchant is currently assigned that role. If user count > 0, deletion returns 400 `ROLE_IN_USE` with the active user count.
- `BR-RBAC-04 — Tenant Scoping`: All custom roles are strictly bound to `merchant_id`. Cross-tenant queries or mutations return 403 `FORBIDDEN`.
- `BR-RBAC-05 — Name Uniqueness within Tenant`: Custom role names must be unique within a merchant (case-insensitive). Duplicate role names return 400 `ROLE_NAME_EXISTS`.
- `BR-RBAC-06 — Granular Capability Identifiers`: Platform permissions use standardized canonical identifiers (e.g. `iam:manage_users`, `pii:unmask`, `order:create`, `shipment:cancel`, `reconciliation:maker_checker`, `audit:view`).
- `BR-RBAC-07 — Immutable Audit Trail`: Role creation, updates, and deletions write immutable audit records to `audit_logs` capturing actor, target role, before/after permissions, and correlation ID.

## UI states

The role and permission management interface in `SCR-RBAC-01` (`/settings/roles`) must implement:

- **Loading:** Skeleton list displayed during role and permission catalogue fetching; save buttons display inline spinner during mutation.
- **Empty:** When no custom roles exist, displays built-in system roles with callout: "Chưa có vai trò tùy chỉnh nào".
- **Validation:** Missing role name, empty permission selection, or duplicate name render inline field errors.
- **Error:** Server or network errors display a persistent error banner with retry option without losing filled form state.
- **Forbidden:** Non-owner actors viewing roles receive view-only permissions; unauthorized edit actions display 403 `FORBIDDEN` error.
- **Success:** Role creation or update displays toast: "Đã lưu vai trò phân quyền thành công" and refreshes role list.
- **Recovery:** Network failure allows safe retry; idempotent role update ensures no duplicate permission rows.

## Acceptance matrix

| AC/Test ID | Scenario | Expected result | Evidence required |
| --- | --- | --- | --- |
| `AC-RBAC-01-01` | Authenticated user requests platform permissions catalog | 200 OK with list of all canonical permissions grouped by category | Supertest integration test |
| `AC-RBAC-01-02` | Owner lists merchant roles | 200 OK with list of system roles and merchant-scoped custom roles | Supertest integration test |
| `AC-RBAC-01-03` | Owner creates new custom role with valid permissions | 201 Created; role stored with `is_system=false` and permissions mapped; audit `ROLE_CREATED` logged | Supertest integration test + DB assertion |
| `AC-RBAC-01-04` | Owner creates custom role with duplicate name in tenant | 400 `ROLE_NAME_EXISTS` canonical validation error | Supertest integration test |
| `AC-RBAC-01-05` | Non-owner actor attempts to create role with permissions they lack | 403 `PRIVILEGE_ESCALATION_DENIED` canonical error; no role created | Supertest integration test |
| `AC-RBAC-01-06` | User attempts to modify built-in system role | 403 `SYSTEM_ROLE_IMMUTABLE` canonical error; system role unmodified | Supertest integration test |
| `AC-RBAC-01-07` | User attempts to delete built-in system role | 403 `SYSTEM_ROLE_IMMUTABLE` canonical error; system role unmodified | Supertest integration test |
| `AC-RBAC-01-08` | Owner updates permissions of a custom role | 200 OK with updated role and permissions; audit `ROLE_UPDATED` logged | Supertest integration test + DB assertion |
| `AC-RBAC-01-09` | Owner attempts to delete custom role that is assigned to active user | 400 `ROLE_IN_USE` canonical error with active user count; role preserved | Supertest integration test |
| `AC-RBAC-01-10` | Owner deletes unassigned custom role | 200 OK; role deleted; audit `ROLE_DELETED` logged | Supertest integration test + DB assertion |
| `AC-RBAC-01-11` | Cross-tenant actor attempts to view or edit custom role | 403 `FORBIDDEN` canonical error; target role unmodified | Supertest integration test |
| `AC-RBAC-01-12` | Missing required role name during creation | 400 `VALIDATION_ERROR` with field errors on `name` | Supertest integration test |
| `AC-RBAC-01-13` | Creation request with empty permission array | 400 `VALIDATION_ERROR` (At least one permission required) | Supertest integration test |
| `AC-RBAC-01-14` | User lacking `Manage users/roles` permission attempts role mutation | 403 `FORBIDDEN`; request rejected | Supertest integration test |
| `AC-RBAC-01-15` | Audit logging failure during role mutation | Transaction rolls back; 500 error returned; role state unmodified | Supertest integration test |
| `AC-RBAC-01-16` | Security inspection of role endpoints and audit logs | No sensitive secrets or tokens exposed; actor and permission changes audit-tracked | Security assertion + `pnpm security:secrets` |

## Verification commands

- `pnpm install --frozen-lockfile`
- `pnpm db:generate`
- `pnpm lint`
- `pnpm format:check`
- `pnpm typecheck`
- `pnpm test`
- `pnpm build`

## Quality gate and security scan evidence

### pnpm security:secrets
```
$ tsx scripts/verify-secrets.ts
================================================================
🔒 SHIP DỄ — BỘ QUÉT BẢO MẬT & CHỐNG LỘ BÍ MẬT (SECRET SCANNER)
================================================================

Đã nạp thành công 4 quy tắc từ .gitleaks.toml:
 - [generic-api-key] Generic High-Entropy Secret or Token
 - [private-key] Private Key Header
 - [aws-secret-key] AWS / S3 Secret Key Pattern
 - [shipde-carrier-live-token] Live Carrier Production Token (GHN, GHTK, ViettelPost, J&T)

🔍 Thực thi Gitleaks native binary CLI...
🔍 [Gitleaks git] Quét lịch sử commit PR (fa5f0946d4db0449929f883246c0816fef00ee06...HEAD)...
🔍 [Gitleaks dir] Quét working tree các thư mục và tệp mã nguồn...

✅ Quét secret hoàn tất: 0 phát hiện vi phạm bí mật trên commit history và working tree.
```

### E2E and build evidence

**Timestamp**: 2026-10-28 15:24:00
**Reviewed Base HEAD**: `e2e75ba2a5198cbc130a934b16812b06029f373a`

#### 1. `pnpm contract:check`
- **Exit Code**: `0`
- **Summary**:
  - OpenAPI Spec Version: `3.1.0`
  - Total endpoints verified: `49` (100% synced with `@shipde/contracts`)
  - Drift count: `0`

#### 2. `pnpm build`
- **Exit Code**: `0`
- **Summary**:
  - Turbo tasks: `8 successful, 8 total` (0 failed)
  - Packages: `@shipde/api`, `@shipde/config`, `@shipde/contracts`, `@shipde/testkit`, `@shipde/ui`, `@shipde/web`, `@shipde/worker`
  - Next.js static pages: `27/27` generated (`0` errors)
  - Prisma Client: Generated (`v6.19.3`)
  - Build duration: `16.239s`

#### 3. `pnpm test:e2e`
- **Exit Code**: `0`
- **Summary**:
  - Turbo tasks: `1 successful, 1 total` (`0` failed)
  - E2E scenarios (`E2E-01` to `E2E-12`): `12/12` passed (`0` failed, 100%)
  - Comprehensive business rules audit: `57/57` passed (`0` failed, 100%)
  - Execution duration: `1.267s`

#### 4. `rbac unit` (`apps/api/src/rbac/rbac.unit.spec.ts`)
- **Exit Code**: `0`
- **Summary**:
  - Tests: `79/79` passed (`0` failed, 100%)
  - Seed retry loop, single in-flight promise, sanitized cause logging, fail-closed 503 assertions, PermissionsGuard seed check, and config validation proven.

#### 5. `rbac supertest` (`apps/api/src/rbac/rbac.supertest.spec.ts`)
- **Exit Code**: `0`
- **Summary**:
  - AC-01 through AC-16 HTTP endpoints verified with DB and audit proofs.
  - Fail-closed HTTP 503 endpoints and readiness probe integration verified.

#### 6. Verification gates (`lint`, `typecheck`, `format:check`, `git diff --check`)
- `pnpm lint`: `12 successful, 12 total` (`0` warnings, `0` errors)
- `pnpm typecheck`: `12 successful, 12 total` (`0` errors)
- `pnpm format:check`: `23/23` files compliant with Prettier (`0` unformatted)
- `git diff --check`: clean (no whitespace or conflict marker errors)

## audit_logs.merchant_id nullability

### Why `merchant_id` is nullable
The `audit_logs.merchant_id` column was made nullable (`DROP NOT NULL`) specifically to support platform-level bootstrap events (such as `SYSTEM_ROLE_PERMISSIONS_RECONCILED` logged during `ensurePlatformSeed`), which run at server initialization or migration time when no customer merchant exists. Decoupling system role reconciliation from customer tenant data prevents bootstrap failure on clean installs.

### Complete Reader & Writer Inventory (file:line)

| Type | File & Line | Context | How it handles `null` |
| --- | --- | --- | --- |
| Writer | `apps/api/src/rbac/rbac.service.ts:261` | `ensurePlatformSeed` | Intentionally passes `merchant_id: null` and `user_id: null` for platform-level system bootstrap. |
| Writer | `apps/api/src/rbac/rbac.service.ts:1115` | `createRole` (`ROLE_CREATED`) | Tenant write: strictly populates non-null `actorSnapshot.merchantId`. |
| Writer | `apps/api/src/rbac/rbac.service.ts:1521` | `updateRole` (`ROLE_UPDATED`) | Tenant write: strictly populates non-null `actorSnapshot.merchantId`. |
| Writer | `apps/api/src/rbac/rbac.service.ts:1792` | `deleteRole` (`USER_ROLE_DETACHED`) | Tenant write: strictly populates non-null `actorSnapshot.merchantId`. |
| Writer | `apps/api/src/rbac/rbac.service.ts:1826` | `deleteRole` (`ROLE_DELETED`) | Tenant write: strictly populates non-null `actorSnapshot.merchantId`. |
| Writer | `apps/api/src/rbac/rbac.service.ts:1850` | `deleteRole` (`ROLE_DELETE_BLOCKED_INACTIVE_WIDENING`) | Tenant write: strictly populates non-null `actorSnapshot.merchantId`. |
| Writer | `apps/api/src/auth/auth.service.ts:2343` | `logAuditEvent` | Tenant write: populates `meta.merchantId` (if present) or `null`. |
| Writer | `apps/api/src/session/session.service.ts:415` | `recordAuditLog` | Tenant write: populates `meta.merchantId`. |
| Writer | `apps/api/src/users/users.service.ts:181` | `recordAuditLog` | Tenant write: populates `actor.merchantId`. |
| Reader | `apps/api/src/rbac/rbac.supertest.spec.ts:263, 454, 524` | `createRole`, `updateRole`, `deleteRole` AC checks | Asserts non-null `merchant_id === MERCHANT_ID_A` for tenant audit rows. |
| Reader | `apps/api/src/rbac/rbac.supertest.spec.ts:757` | Security inspection AC-16 | Filters `where: { merchant_id: SEED_MERCHANT_ID }`. PostgreSQL SQL equality `merchant_id = $1` filters out all null rows; null platform rows never leak into tenant results. |
| Reader | `apps/api/src/auth/auth.login.supertest.spec.ts:221, 325, 688` | Auth login audit verification | Filters `where: { action }` and `where: { entity_id }`. Does not assume non-null merchant_id. |
| Reader | `apps/api/src/auth/auth.supertest.spec.ts:799, 1201` | Auth password reset verification | Filters `where: { entity_id }`. Safe against null values. |
| Reader | `apps/api/src/users/users.mfa-reset.supertest.spec.ts:121` | Admin MFA reset audit count | Filters `where: { action, entity_id }`. Safe against null values. |
| Reader | `apps/api/src/rbac/rbac.unit.spec.ts:3512, 3915` | Unit test suite | Proves strict tenant isolation and null-safety across all readers. |

### Proving Tests
1. `Finding 1 (Round 14 / P1-01): audit_logs contract ensures tenant mutations populate non-null merchant_id while platform seed logs without merchant dependency` (`apps/api/src/rbac/rbac.unit.spec.ts:3512`)
2. `Finding 3 (Round 15 / P1-03): audit_logs.merchant_id readers and writers are null-safe and downstream queries isolate properly` (`apps/api/src/rbac/rbac.unit.spec.ts:3915`)
3. `AC-RBAC-01-03, 08, 10, 16` (`apps/api/src/rbac/rbac.supertest.spec.ts`)

## WHERE

- `apps/web/src/app/settings/roles/page.tsx:76` — `SCR-RBAC-01` (`/settings/roles`) roles and permissions management page.
- `apps/web/e2e/roles-settings.interactions.spec.ts:118` — Chromium Playwright + Axe WCAG 2.1 AA interactions harness for `/settings/roles`.

## Verify & RED

- RED: Prior to Slice B2, `/settings/roles` only had static `renderToStaticMarkup` unit coverage and lacked a Chromium Playwright + Axe WCAG 2.1 AA interactions harness verifying async `GET /api/v1/permissions` + `GET /api/v1/roles` hydration and error-retry recovery.
- Command: `bunx playwright test -c playwright.interactions.config.ts e2e/roles-settings.interactions.spec.ts --workers=1`
- GREEN: Passes 2/2 Playwright browser tests with 0 Axe WCAG 2.1 AA violations.

## Open questions

1. **Role Inheritance vs. Flat Roles:** Current specification defines roles with flat permission arrays. Whether custom roles can inherit from a base system role (e.g. `OPS_CSKH` plus `pii:unmask`) is deferred to future authorization refactoring.
2. **Dual-Authorization for Sensitive Role Permissions:** Granting high-risk permissions (such as financial discrepancy approvals `p_discrepancy` or unrestricted PII export) is currently restricted to `OWNER`. Whether delegating these permissions requires two-person approval (maker-checker) is pending policy resolution.
3. **Step-Up Authentication for Sensitive Role Grants:** Per RBAC-APPROVAL-MATRIX enforcement rules, assigning high-risk capabilities (`pii:unmask`, `iam:grant_action_permission`, `reconciliation:approve_rate_policy`) requires fresh session or step-up MFA assurance (`authAssurance === 'MFA'` or `mfaVerifiedAt`). Password-only sessions are rejected with 403 `MFA_FRESH_AUTH_REQUIRED`.
4. **Audit Log Schema Contract (`audit_logs.merchant_id` nullable):** `audit_logs.merchant_id` was adjusted to nullable (`DROP NOT NULL`) to support platform-level system audit logs (such as system role seed reconciliation) that execute outside customer tenant contexts without depending on customer merchant records. All tenant-scoped operations (`createRole`, `updateRole`, `deleteRole`, user role assignments) strictly populate `merchant_id`. Existing database rows retain non-null values. Codebase audit verified that all writers (`auth.service`, `session.service`, `users.service`, `rbac.service`) and readers (`rbac.supertest`, `auth.supertest`, etc.) safely handle nullable `merchant_id`. Downstream queries filtering by `merchant_id` return tenant-scoped logs without regression, while administrative/platform queries can filter `WHERE merchant_id IS NULL`.

### UI wave: permission matrix (2026-12-08)

/settings/roles adds a read-only role × permission matrix built from GET /permissions and GET /roles. It groups rows by permission category, pins the role header row, the group rows and the permission column, gives each role its own column, and labels every checkbox "<role>: <permission>". The view, create/edit and delete dialogs keep focus and close on Escape, and the delete dialog does not close while a save is in flight. The H1 is "Vai trò", the actions are "Tạo vai trò" and "Xóa vai trò", and the read-only note is one line. No API or contract change.

## Platform Admin roles gate verification

Shop roles belong to one shop. Platform Admin has no shop, so `/settings/roles` opened by URL read `/permissions` and `/roles` only to get 403. The page is now wrapped in the shared `PermissionGate` from FEAT-SRC-03. Platform Admin sees "Không áp dụng cho quản trị nền tảng" with a link to `/admin` and no request is sent. Shop roles are unchanged. `apps/web/e2e/roles-settings-gate.interactions.spec.ts` covers the Platform Admin case. Typecheck and targeted lint and format passed.

## Follow-up: role navigation and permission gates (2026-12-09)

UI QA per role on main found menu gaps, menu entries that led to 403 pages, and screens that showed full forms to roles that cannot use them. The RBAC matrix stays the source of truth; where it is silent the least-privilege option that unblocks the documented job was chosen and is recorded here.

**Decision: carrier-account picker read.** `GET /api/v1/carrier-accounts` keeps its FEAT-CAR-02 D2 audience (`iam:connect_observe_token`). A new `GET /api/v1/carrier-accounts/options` (`listCarrierAccountOptions`) serves a picker to any role holding one of `iam:connect_observe_token`, `shipment:create_update`, `reconciliation:import_settlement_bank`, `reconciliation:run_review_audit`, `reconciliation:view_contract_rates`, `reconciliation:author_rate_policy` or `reconciliation:approve_rate_policy` (`ACCOUNT_OPTION_PERMISSIONS`). These are the permissions whose matrix jobs select a carrier account (create shipments, import statements, run audits, read or author rate and settlement policies). The read is checked live on one RepeatableRead snapshot, keeps the tenant filter and the caller's carrier-account/warehouse scope exactly as the full list does, denies platform operators, and returns only `id, carrier_code, alias, environment, permission_profile, status, warehouse_id`: no credential, vault reference, external account reference, expiry or health. WAREHOUSE holds none of these permissions and stays denied. OPS_CSKH can now use `/shipment-drafts/bulk-create` and single create; ACCOUNTANT picks accounts from a list on carrier statements, settlement thresholds, settlement policies, effective rate, rate versions, rate contract documents and waybill matches. When the list read fails, each screen shows a message with the reference id and falls back to the UUID input.

**Navigation (`apps/web/src/components/shell/navigation.ts`).**
- New entries: `/pickups` (`shipment:print_handover`, the pickup-requests API permission) and `/returns/scan` (`shipment:receive_return`, the return-scan API permission) in "Vận hành giao hàng", with real breadcrumbs; `/search` for members holding `order:view`, `order:view_create`, `shipment:track_exceptions`, `reconciliation:view_contract_rates`, `reconciliation:run_review_audit` or `search:tenant_wide` (the search API scopes its own results).
- Scope rules from `/me` (`store_scopes`, `warehouse_scopes`, `custom_role_id`) now hide entries the API would refuse: billing needs the system owner or `*` store and warehouse scope (RenewalService); the audit log and the audit-log part of export history need role OWNER or `*` store scope (`authorizeAuditReader`). The API still decides.
- Account menu: "Thiết lập ban đầu" only for role OWNER; "Thông báo" hidden for PLATFORM_ADMIN. `/admin/jobs` hides the OWNER-only notification-deliveries link for platform admins; `/admin/audit` shows a platform-admin message pointing at the per-shop operator audit log instead of the shop-owner refusal. The `/settings/carriers` denial now offers "Về trang chủ".

**Page gates (shared `PermissionGate`).** `/shipping-options/quotes` needs `shipment:quote_carrier`; `/pickups/new` needs `shipment:print_handover`; `/orders/new` needs `order:view_create` (ACCOUNTANT no longer sees "Chưa có kho gửi"), and without `iam:shop_config` the missing-warehouse hint says to ask the owner instead of linking to "Quản lý kho"; `/settings/roles` needs `iam:manage_users` (the API is unchanged so the shell keeps reading `/roles`). The users-page invite button is left to the users bulk-scope PR, and the prototype `/?view=` entries to the prototype-removal PR.

Limitations: `/returns/scans/[id]` breadcrumbs still read "Trang hiện tại"; the statement-history and bank-allocation account lookups still take a typed UUID; Playwright specs were updated but run only in CI.

## Follow-up: page gates for screens the API refuses (2026-12-10)

UI QA round 2 (10/12) found shop screens that still mounted working forms for roles the API refuses (403 only on save). Each screen now uses the shared `PermissionGate` with the permission its API checks, so a denied role sees the forbidden state, Platform Admin sees "Không áp dụng cho quản trị nền tảng", unknown grants show the pending state, and no request is sent:

| Screen | Permission (API constant) | Denied system roles |
|---|---|---|
| `/returns/scan` | `shipment:receive_return` (RETURN_SCAN_PERMISSION) | OPS_CSKH, ACCOUNTANT, FINANCE, Platform Admin |
| `/reconciliation/carrier-statements` | `reconciliation:import_settlement_bank` (IMPORT_PERMISSION; upload, promotion and history reads) | OPS_CSKH, WAREHOUSE, Platform Admin |
| `/shipment-drafts/bulk-create` | `shipment:create_update` (SHIPMENT_DRAFT_PERMISSION) | WAREHOUSE, ACCOUNTANT, FINANCE, Platform Admin |
| `/pickups` | `shipment:print_handover` (PICKUP_PERMISSION) | OPS_CSKH, ACCOUNTANT, FINANCE, Platform Admin |
| `/shipments/labels` | `shipment:print_handover` (LABEL_PERMISSION) | OPS_CSKH, ACCOUNTANT, FINANCE, Platform Admin |
| `/support`, `/support/[id]` | `support:request_read` | Platform Admin (the support API refuses platform operators) |
| `/support/new` | `support:request_create` | Platform Admin |

ACCOUNTANT keeps `/reconciliation/carrier-statements`: it holds `reconciliation:import_settlement_bank`, and its round-2 blocker there was the missing carrier account, not the page.

`/settings/routing-policy` and `/settings/recommendation-weights` stay readable with `shipment:quote_carrier`; without `iam:shop_config` (the POST permission of both) the inputs are disabled, presets, "Đặt lại" and the save button are hidden, and the page says "Chỉ xem. Cần quyền cấu hình cửa hàng…", like `/settings/privacy`. The API is unchanged and still decides.

Evidence: `apps/web/src/tests/page-permission-gates.test.tsx` (denied, allowed and pending cases for five more screens; the `/returns/scan` cases fail on the old page), `apps/web/e2e/page-gates-merchant-only.interactions.spec.ts` (Platform Admin on `/returns/scan`, `/support`, `/support/new`; accountant on `/returns/scan`; OPS on carrier statements; no request sent), read-only cases in `routing-policy` and `recommendation-weights` interaction specs. `return-scan`, `routing-policy` and `recommendation-weights` specs now give the shell role the permission the page needs.

**Final QA follow-up to #1462 (2026-12-10).** Platform admins see the shop-page gate before any page request and skip the profile warehouse picker. Merchant access follows the API grants, including both case read and redelivery, either shop read grant, any export resource grant, and the selected carrier tab. Denied cancellation shows “Thiếu quyền” before the shipment lookup. Evidence: `page-permission-gates.test.tsx` and `page-gates-merchant-only.interactions.spec.ts` cover denied requests and allowed merchants.

Allowed paths for this follow-up: `apps/web/src/app/` page files for exceptions (workbox, assignment, redelivery), dashboard, reports, reconciliation/bank-statements, shipments/[id]/cancel, onboarding, admin/audit and settings/{users,notifications,carriers,billing,exports,shop}; `apps/web/src/components/{shell/PermissionGate,ProfileSettingsTab}.tsx`, `apps/web/src/tests/page-permission-gates.test.tsx` and `apps/web/e2e/{page-gates-merchant-only.interactions.spec,permission-gate-fixtures}.ts`.
