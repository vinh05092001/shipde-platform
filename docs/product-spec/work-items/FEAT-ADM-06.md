# FEAT-ADM-06 — Platform admin sets each shop's capabilities and resource limits

## Control

| Field | Value |
|---|---|
| Work Item ID | FEAT-ADM-06 |
| Feature ID | FEAT-ADM-06 |
| Status | READY_FOR_CODEX |
| Delivery order | 416 |
| Branch | feat/feat-adm-06-capabilities-limits-0912 |
| Dependencies | FEAT-ADM-04 API (#1405); web delivery (#1420) follows the FEAT-ADM-04 web slice (#1406) |
| Difficulty | L4 |
| Reuse Decision | IN_REPO — FEAT-ADM-04 entitlement tables and service, AdminAuthGuard, AuditLog |
| Risk | HIGH — server-side refusal of shop writes in eleven modules and blocking of new users, warehouses, branches and carrier accounts |
| Assigned author | Claude (wave 4, 2026-12-09), Codex for the operator-assigned PR #1419 repairs at 9a0cdb5202f91dcde9b56299bfb6d2652e103798 |
| Reviewer | Independent cross-family reviewer |
| Allowed paths | prisma/schema.prisma, prisma/migrations/20261209960000_shop_capability_catalog/, apps/api/src/auth/, apps/api/src/body-parsers.ts, apps/api/src/users/, apps/api/src/bank-statements/, apps/api/src/bank-matches/, apps/api/src/bank-allocations/, apps/api/src/quotes/, apps/api/src/orders/order-error.filter.ts, apps/api/src/shipment-drafts/shipment-draft-error.filter.ts, apps/api/src/recommendation-weights/recommendation-weights.filter.ts, apps/api/src/shops/, apps/api/src/imports/, apps/api/src/source-order-imports/, apps/api/src/shipment-create/, apps/api/src/exports/, apps/api/src/bulk/, apps/api/src/claim-submissions/, apps/api/src/invitations/, apps/api/src/warehouses/, apps/api/src/branches/, apps/api/src/carrier-accounts/, apps/api/src/settlement-periods/closed-period-guard.unit.spec.ts, apps/api/src/onboarding/onboarding.unit.spec.ts, apps/api/src/addresses/canonical-address.lock-order.unit.spec.ts, apps/api/test-manifest/1005-shop-capabilities-limits.txt, apps/web/src/app/admin/shops/, apps/web/src/features/shop-entitlements/, apps/web/src/components/shell/navigation.ts, apps/web/src/components/shell/AppShell.tsx, apps/web/src/components/BranchManagementView.tsx, apps/web/src/components/WarehouseManagementView.tsx, apps/web/src/components/UserManagementTab.tsx, apps/web/src/features/carriers/accounts/, apps/web/src/features/claim-submit/ClaimSubmitPanel.tsx, apps/web/src/features/shipment-bulk-create/SelectForBulk.tsx, apps/web/e2e/shop-entitlements.interactions.spec.ts, apps/web/e2e/shop-capabilities-console.interactions.spec.ts, apps/web/src/tests/shop-entitlements.test.tsx, docs/product-spec/docs/01-product/MASTER-FEATURE-CATALOG.md, docs/product-spec/contracts/openapi.yaml, packages/contracts/src/, docs/product-spec/docs/00-control/TRACEABILITY.md, apps/web/src/features/shop-security/StepUp.tsx (shared step-up sign-in, L7), this item and its register row |

## Business outcome

FEAT-ADM-04 let the platform lock or open one report per shop. The owner then asked for the full set (`security-1208/admin-capabilities-spec.md`, decisions D3, D4 and D5, binding for wave 4). A platform administrator can now switch six product capabilities per shop, each optionally until an expiry date, and cap how many users, warehouses, branches and carrier accounts a shop may add. The shop console hides what is switched off and explains a reached limit next to the create button. The server is the control: every capability is refused at its module's service entry, and every limit is checked in the transaction that adds the resource.

## Source requirements

The [feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) assigns per-shop capabilities and limits to FEAT-ADM-06. The [OpenAPI contract](../contracts/openapi.yaml) defines the limit values, usage and refusal fields. Decisions D3–D5 below carry the owner's wave 4 requirements for defaults, capability refusals and which resources occupy a slot.

## Decisions

| ID | Decision |
|---|---|
| D3 | Existing and new shops get every capability ON and every limit NULL (unlimited). A missing override or limits row is version 0. |
| D4 | Catalog: CARRIER_PERFORMANCE_READ, COD_BANK_RECONCILIATION, AUTO_ROUTING, BULK_IMPORT, DATA_EXPORT, CLAIMS. An override may carry `effective_until` (future, at most one year); after it passes the default applies again and the stored override stays visible as `lapsed`. A refused call is 403 `CAPABILITY_DISABLED` with `capability`. |
| D5 | `max_active_users` (active users plus pending, unexpired invitations), `max_warehouses` (active), `max_branches` (active), `max_carrier_accounts` (every state except REVOKED/DISABLED). Checked only on create, invite, invitation revival and reactivation; 409 `SHOP_LIMIT_REACHED` with `limit_key`, `current` and `limit`. Lowering a limit below usage is allowed and only blocks the next addition. |
| D2 | Every change needs reason `SHOP_REQUEST`, `PLATFORM_REVIEW` or `TRIAL` and a note of 1–500 characters, an active shopless PLATFORM_ADMIN (AdminAuthGuard, MFA; fresh MFA since L7), `expected_version`, and an immutable audit row (`shop.entitlement_changed`, `shop.limits_changed`) in the same transaction. Replaying the current state writes nothing. |
| D1 | The shop's own COD data is never withheld. Bank reconciliation reads, claim reads, import reads and the download of already-created exports stay open when the capability is off. The API on main has no shop COD export route; nothing COD-related is gated. |
| L1 | FEAT-ADM-04's carrier-performance routes stay as an alias with their original command and response; they share the catalog row and version. The carrier report keeps FEAT-ADM-04's 403 `FORBIDDEN`. |
| L2 | A paused shop keeps its overrides and limits; admin reads and writes on it return 403 `SHOP_INACTIVE` as in FEAT-ADM-04. |
| L7 | Recorded on 2026-12-10 under the Operator's standing authorization (owner said: tự quyết). Every capability or limit change (`PUT .../entitlements/{capability}`, the FEAT-ADM-04 alias `PUT .../entitlements/carrier-performance` and `PUT .../limits`) needs MFA verified in the last 30 minutes, the shop security rule of FEAT-ADM-07 D1/D8 (`isMfaAssuranceFresh`, 403 `MFA_FRESH_AUTH_REQUIRED`). Reads keep the MFA-session rule. A session without MFA still gets 403 `MFA_REQUIRED` from AdminAuthGuard. The check order follows shop security: the fresh check is part of the first operator check in `withAdminShop`, before the shop row is locked, the body is parsed or anything is written. It is repeated under the operator share lock. These routes have no idempotency store, so no replay record exists to protect. The SePay manual match reuses `liveOperator` without this check, because it is outside FEAT-ADM-06. The admin page shows the shop security step-up for both codes: the same "Đăng nhập lại với xác thực hai yếu tố" sign-in link from `features/shop-security/StepUp.tsx`, a message that nothing was saved, and the controls cleared with no further request. |
| D6 | Branch PATCH and dedicated activation check the tenant-scoped branch status under a row lock. Warehouse PATCH uses the status from its existing pickup row lock. An already-active resource consumes no additional slot, and creating an inactive branch is allowed at capacity. |
| D7 | Additions acquire a merchant key-share lock before locking the limits row and reading the cap. Admin changes take the merchant update lock first. On first configuration the admin versions the merchant tuple so a writer with an older repeatable-read snapshot must retry. |
| D8 | One SQL statement counts active users and pending, unexpired invitations for the same merchant. An invitation accepted during enforcement still contributes exactly one seat. |
| D9 | Capability refusals carry the catalog identifier through the HTTP error filters. The OpenAPI 3.1 limit value accepts either an integer in 0–100000 or JSON null. |

## Enforcement points

| Capability | Service entry (refused) | Stays open |
|---|---|---|
| COD_BANK_RECONCILIATION | bank statement import, bank import promotion, exact-match run, reference-match unlink, allocation create, allocation reversal | statement reads, match list, allocation list |
| AUTO_ROUTING | routing decision without a `strategy` (the shop policy would decide), routing policy save with `enabled=true`, shop profile `auto_routing_enabled=true` | a decision with an explicit strategy, switching auto-routing off. Carrier fallback has no automatic decision on main (the plan is an evidence read) |
| BULK_IMPORT | import upload and promote, source-order staging, shipment-draft bulk-create and bulk-create jobs | import reads, source-order profile detection |
| DATA_EXPORT | `POST /api/v1/exports` (users, warehouses, audit logs), bulk action `export_csv` | export list, detail and download; an import's own issue report |
| CLAIMS | claim submission | claim reads |

| Limit | Checked at |
|---|---|
| max_active_users | invitation create; resend of an expired invitation; user reactivation; bulk user ACTIVATE (per item) |
| max_warehouses | warehouse create; inactive→active update; bulk ACTIVATE; warehouse import (net additions) |
| max_branches | active branch create; PATCH to ACTIVE; branch activate; bulk ACTIVATE; branch import (net additions) |
| max_carrier_accounts | carrier account connect |

The capability check reads the catalog once per request (cached on the request's actor). `/api/v1/me` returns `capabilities` and `shop_limits` (only the limits that are set, with `used` and `reached`) so the console can hide entry points; a read failure returns null and hides nothing.

## Acceptance matrix

| ID | Outcome | Evidence |
|---|---|---|
| AC1 | Every shop lists six capabilities, all on by default at version 0; limits are null with usage. | `shop-catalog-admin.supertest.spec.ts`, migration on PostgreSQL 16 |
| AC2 | Tenants, unauthenticated callers and bad input are refused; unknown capability or shop is 404. | `shop-catalog-admin.supertest.spec.ts`, `shop-capabilities.unit.spec.ts` |
| AC3 | An override with expiry applies at commit, is audited immutably with reason and note, conflicts when stale and lapses back to the default. | supertest (concurrent writes 200/409, audit UPDATE refused, lapse), unit |
| AC4 | With a capability off, the representative write of each module is 403 `CAPABILITY_DISABLED`, reads stay open and another shop is unaffected. | `shop-capabilities.supertest.spec.ts`, module unit specs |
| AC5 | A limit blocks the next addition with 409 `SHOP_LIMIT_REACHED`, counts pending invitations, never removes rows when lowered below usage, and null is unlimited again. | `shop-limits-enforcement.supertest.spec.ts`, module unit specs |
| AC6 | The FEAT-ADM-04 alias keeps its shape and shares the version. | supertest, `shop-entitlements.unit.spec.ts`, `carrier-performance.supertest.spec.ts` |
| AC7 | The admin page changes each capability (with expiry) and the limits with reason and note, shows usage beside each limit, warns below usage, and keeps conflict, refusal, paused shop and failure states distinct. | `apps/web/e2e/shop-entitlements.interactions.spec.ts` |
| AC8 | The console hides disabled nav entries and shows the limit message on the create buttons. | `apps/web/e2e/shop-capabilities-console.interactions.spec.ts`, `shop-entitlements.test.tsx` |
| AC9 | At capacity, an inactive branch can be created and an active branch can be saved. PATCH activating an inactive branch returns 409. | `branches.unit.spec.ts` |
| AC10 | An activation queued while another transaction deactivates the target and fills its slot returns 409 and leaves the branch or warehouse inactive. | Branch and warehouse units, `shop-limits-races.supertest.spec.ts` |
| AC11 | A waiting addition observes a lowered cap. A repeatable-read writer with an older unlimited snapshot retries after the first cap is committed. | `shop-capabilities.unit.spec.ts`, `shop-limits-races.supertest.spec.ts`, `shop-limits-enforcement.supertest.spec.ts` |
| AC12 | Accepting a pending invitation while a user reactivation is counting seats preserves the occupied seat and returns 409 at capacity. | `shop-capabilities.unit.spec.ts`, `shop-limits-races.supertest.spec.ts` |
| AC13 | Disabled automatic routing and the representative gated writes return 403 with the expected capability. All four integer limits accept JSON null. | `shop-capabilities.supertest.spec.ts`, OpenAPI generation and drift check |
| AC14 | A capability, alias or limits change with MFA verified more than 30 minutes ago gets 403 `MFA_FRESH_AUTH_REQUIRED` and writes no override, limit row or audit, even for an invalid body. MFA that goes stale while waiting for the shop lock is refused under the lock. Reads with the same session return 200. A session without MFA still gets `MFA_REQUIRED`. MFA verified 29 minutes ago is accepted. The admin page shows the shop security step-up sign-in and treats the change as not applied. | `shop-capabilities.unit.spec.ts`, `shop-catalog-admin.supertest.spec.ts`, `shop-entitlements.interactions.spec.ts` |

## UI states

Admin page `/admin/shops/[id]/entitlements`: loading, loaded, saving, saved (after the committed next version), validation error (field marked `aria-invalid` with a `role="alert"` message and focus moved), version conflict (reload), refused, MFA required or stale (step-up sign-in, L7), paused shop, failure with retry. A limit set below usage shows a warning but saves.

Console: a capability that is explicitly off hides its nav entry (bulk import entries, export history, auto-routing settings, carrier performance report, bank reconciliation) and replaces the claim submit button with a note. A reached limit disables invite, create warehouse, create branch and connect carrier account with "Đã đạt hạn mức N …. Liên hệ quản trị nền tảng để nâng hạn mức."

## WHERE

- `apps/api/src/auth/shop-entitlements.controller.ts:40` exposes the platform administration routes.
- `apps/api/src/auth/capability-gate.ts:74` checks shop capabilities at service entry.
- `apps/api/src/auth/shop-limits.ts:108` enforces resource limits inside the write transaction.

## Verify & RED

From `apps/api`, run `bun test ./src/auth/shop-capabilities.supertest.spec.ts` to verify that disabling a capability refuses writes for the selected shop while its reads and another shop's writes still work.

## Verification commands

```
cd apps/api
bun test ./src/auth/shop-capabilities.unit.spec.ts
bun test ./src/auth/shop-catalog-admin.supertest.spec.ts
bun test ./src/auth/shop-capabilities.supertest.spec.ts
bun test ./src/auth/shop-limits-enforcement.supertest.spec.ts
bun test ./src/auth/shop-limits-races.supertest.spec.ts
cd ../web
bun x playwright test e2e/shop-entitlements.interactions.spec.ts e2e/shop-capabilities-console.interactions.spec.ts
```

## Release and rollback

Migrate first (`20261209960000_shop_capability_catalog`: relaxes FEAT-ADM-04's CHECKs, seeds the catalog ON, adds `effective_until` and `shop_limits`, and protects `shop.limits_changed` audit rows). Nothing changes for a shop until an administrator sets an override or a limit. Rollback: clear overrides and limits (set them back through the API), then deploy the previous build; keep the tables and audit history.

## Delivery verification

Built on `feat/feat-adm-04-shop-entitlements-api-0912` (#1405) at 7da788fb4. On a disposable PostgreSQL 16 cluster `prisma migrate deploy` applied every migration; the schema diff showed no drift for the new tables, the old single-capability CHECKs were gone and the six capabilities were seeded enabled. Locally: API typechecks (src and spec), every touched unit spec, and the PostgreSQL supertests for the new suites and the touched modules (bank statements, bank matches, bank allocations, quotes, shops, source orders, bulk create, exports, claim submissions, bulk, warehouses, branches, users, carrier accounts, carrier performance) passed. The imports upload/promote and invitations supertests need S3 and Redis, which CI provides. Web typecheck, unit tests and the two Playwright specs passed against a stub server.

On CI head 2b20072577cdb0432be3c956597eae180f0d26e9, three onboarding warehouse cases stopped at `readLimits` because their fake transaction lacked the `shopLimit` delegate. The onboarding fixture now returns a missing limit row, which exercises the unchanged unlimited-shop behavior.

### PR #1419 review verification

| Acceptance | RED on 9a0cdb520 | GREEN on the repaired checkout |
|---|---|---|
| AC9 | General branch PATCH admitted an extra active branch and inactive creation returned 409. | Both branch unit regressions pass. |
| AC10 | The branch and warehouse HTTP requests each returned 200 after the competing transaction filled the slot. | Both return 409 with usage 1 and limit 1. The target rows stay inactive. |
| AC11 | User reactivation waited for the limit write, then returned 200 against the previous cap. | The HTTP request returns 409 against the committed cap. A separate repeatable-read test covers a first limit set through the admin API. |
| AC12 | User reactivation returned 200 when an invitation became an active user during the count. | The same interleaving returns 409 with both occupied seats counted. |
| AC13 | A representative refusal omitted the capability field. The OpenAPI 3.1 limit types excluded null. | HTTP assertions cover the representative writes, automatic routing decisions and policy saves. All four value schemas declare integer or null. Regeneration and drift verification passed. |

Local verification used a disposable PostgreSQL 16 database with the repository migrations. The 15 focused unit suites passed 330 tests. The four FEAT-ADM-06 PostgreSQL suites passed 18 tests. Both API typechecks, API lint, documentation validation, strict Work Item validation, formatting, OpenAPI verification, the hardcode guard, the secret scan and `git diff --check` passed.

### Web delivery (PR #1420, 09/12)

The admin page `/admin/shops/[id]/entitlements` lists every capability and resource limit for a shop. Each change sends `expected_version` and shows as saved only when the server returns the next version with the requested value; a 409 or a lost answer asks for a reload. The shop console reads `capabilities` and `shop_limits` from `/me`: a menu entry is hidden only when its capability is explicitly off (unknown shows everything), and create buttons at a reached limit are disabled with the limit message. The API side shipped in #1419. Verified with `bunx tsgo --noEmit` in apps/web, `bun test` on app-shell, navigation-routes and shop-entitlements (10/0), and the Playwright interactions specs `shop-entitlements`, `shop-capabilities-console`, `carrier-performance` and `exception-workbox` (51/0).

### Admin page follow-up (10/12)

L2 and FEAT-ADM-05 L1 apply to every inactive shop. After `SHOP_INACTIVE`, the page reads the selected shop's lifecycle and shows its shared label (Đã đóng, Tạm khóa or Hạn chế). Capabilities and limits remain unavailable. A confirmed limits save is announced beside “Lưu hạn mức”.

AC7 evidence: `shop-entitlements.test.tsx` covers the three labels and the fallback for an unverified state. `shop-entitlements.interactions.spec.ts` reproduced all three incorrect labels and the misplaced notice before the fix, then passed all 13 cases. All changes use existing allowed paths.

### Web follow-up: switched-off capability state (UI QA 10/12 N1)

UI QA round 2 found a capability the platform locked shown with role-permission text ("Tài khoản của bạn chưa có quyền…"), so the shop could not tell a missing role permission from a feature Ship Dễ switched off. The web now shows one distinct state for D4 refusals:

- Shared helper `apps/web/src/features/shop-entitlements/capability-off.tsx`: `capabilityOffOf(body)` reads only 403 `CAPABILITY_DISABLED` and its `capability` (D9; an unknown id reads as `UNKNOWN`), `capabilityOffMessage` ("Ship Dễ đã tắt tính năng “…” cho cửa hàng. Liên hệ Ship Dễ nếu cần mở lại."), `CapabilityOffPanel` (`data-testid="state-capability-off"`, info tone, keeps the lookup code) and `CapabilityGate`. Any other 403 keeps its role or scope text.
- Wired into every web client of a gated module: COD bank reconciliation (bank statements, allocations and reversal, match suggestions, reference matches and unlink), DATA_EXPORT (warehouse and user export dialogs; the D-B1-2 early lock on the 403 status line is unchanged and the panel replaces the role text once the body is read), BULK_IMPORT (imports upload and promotion, source-order imports), AUTO_ROUTING (routing-policy save when enabling, routing decision without a strategy) and CLAIMS (claim submit outcome `capability-off`, locked like forbidden). Reads that D1 keeps open are unchanged.
- CARRIER_PERFORMANCE_READ: the report keeps FEAT-ADM-04's 403 `FORBIDDEN` (L1), so `/reports` is wrapped in `CapabilityGate` and a 403 while `/me` says the capability is off shows the switched-off state; a `CAPABILITY_DISABLED` body would also map to it. With the capability on or unknown, the role text stays.
- Not changed here: shipment bulk create (its entry point is already hidden by `SelectForBulk`; the bulk-create screen is owned by a concurrent shipment-draft fix).

Evidence: `apps/web/src/tests/capability-off-state.test.tsx` (helper, carrier performance body and gate, claim submit, routing decision, routing-policy save), `bank-capability-off.test.ts`, `import-export-capability-off.test.ts`, one case in `import-upload-store.test.ts`; Playwright cases in `bank-reference-matches`, `source-order-imports` and `warehouse-export` interaction specs.

### Fresh MFA for capability and limit changes (10/12)

Platform-admin QA found that capability and limit changes succeeded with MFA verified more than 30 minutes earlier, while shop security (FEAT-ADM-07) refuses the same session. L7 records the decision on 2026-12-10 under the Operator's standing authorization (owner said: tự quyết). FEAT-ADM-05 adopts the same rule for lifecycle changes in its own PR.

- API: `liveOperator` in `admin-shop-tx.ts` selects the session's MFA assurance and, for a write, checks `isMfaAssuranceFresh`. `withAdminShop` passes the write flag to the first check and repeats the check under the share lock. The OpenAPI descriptions of the three PUT routes name both codes.
- Web: `/admin/shops/[id]/entitlements` maps `MFA_FRESH_AUTH_REQUIRED` and `MFA_REQUIRED` to the shop security step-up. It shows the message and the shared `StepUpSignIn` link, clears the capabilities and limits, and disables reload.

AC14 evidence:

- `shop-capabilities.unit.spec.ts`: a stale capability, limits, alias or invalid-body change is refused after the session read only, with no write. A session that goes stale under the lock is refused after both locks. Stale reads return data and 29 minutes passes. This test failed against the previous `admin-shop-tx.ts` (11 passed, 1 failed). With the change, `shop-capabilities` and `shop-entitlements` unit specs pass 17 of 17. The entitlement unit fixture now carries a fresh MFA session.
- `shop-catalog-admin.supertest.spec.ts` on PostgreSQL 16: a stale admin gets 403 `MFA_FRESH_AUTH_REQUIRED` on every change route, and a no-MFA admin gets `MFA_REQUIRED`. There are zero override rows, limit rows and audit rows, and the three reads return 200. An admin verified 29 minutes ago then writes one override and one limit row with two audits. 6 of 6 passed. `shop-capabilities` (3), `shop-limits-enforcement` (6) and `carrier-performance` (6) supertests pass unchanged because their admin fixtures verify MFA at creation.
- `shop-entitlements.interactions.spec.ts`: `MFA_FRESH_AUTH_REQUIRED` on a capability and a limits change, and `MFA_REQUIRED` on a capability change, show the step-up text and sign-in link. There is no success notice, no rows or save button, reload is disabled and one PUT is sent. `MFA_REQUIRED` on the first read shows the step-up with no controls. 17 of 17 passed, with `shop-capabilities-console` 2 of 2.

UAT follow-up (2026-12-11): after a step-up or forbidden refusal the capability card no longer stays blank. It says the list is withheld so stale data is not reused, and points to the notice above. `shop-entitlements.interactions.spec.ts` asserts the note on the three L7 step-up cases: 3 failed before the change, 17 of 17 pass after.
