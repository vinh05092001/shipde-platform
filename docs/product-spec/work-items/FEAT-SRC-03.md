# FEAT-SRC-03 — Validate a source order before it is saved

## Control

| Field | Value |
|---|---|
| Work Item ID | `FEAT-SRC-03` |
| Feature ID | `FEAT-SRC-03` |
| Status | `IN_PROGRESS` |
| Delivery order | 41, S03, Orders, addresses and quotes |
| Dependencies | Registered prerequisite `TASK-FOUND-04` (MERGED). Extends the merged `FEAT-SRC-01` orders module (`6ccd8ad0`). Uses merged `FEAT-RBAC-01`, `FEAT-RBAC-02` scopes, `FEAT-WH-01` warehouses and `FEAT-ORG-02` branches. Does not depend on the in-flight `FEAT-AVL-01` or `FEAT-ADR-01` branches. |
| Assigned author | `CLAUDE` (Plan + Slice A1/A2); `MIMI` (Slice B, 2026-12-05; under the Operator's standing authorization) |
| Difficulty | `L3` |
| Reuse Decision | `IN_REPO` |
| Risk | HIGH. Validation decides whether an order with recipient PII and COD can be saved, and a duplicate lookup must not reveal another shop's orders. |
| Allowed paths | Slice B: `apps/web/src/features/order-validation/**`, `apps/web/src/app/orders/validate/**`, `apps/web/src/tests/order-validate.test.ts`, `apps/web/e2e/order-validate.interactions.spec.ts`, this Work Item, its register row and its TRACEABILITY row. A1/A2 (merged): `apps/api/src/orders/**`, `apps/api/package.json`, `docs/product-spec/contracts/openapi.yaml`, `packages/contracts/src/openapi.ts`, `packages/contracts/src/index.ts`, `prisma/schema.prisma`, `prisma/migrations/**`, `apps/api/test-manifest/970-order-ack.txt`. Permission gate (09/12): `apps/web/src/components/shell/PermissionGate.tsx`, `useOptionalAuth` in `apps/web/src/context/AuthContext.tsx`, `apps/web/e2e/permission-gate.interactions.spec.ts`, `apps/web/e2e/permission-gate-fixtures.ts` and the optional `permissions`/`me`/`rolesFailures` inputs of `serve` in `apps/web/e2e/cod-ledger-harness.ts`. Shell grants state (09/12): the `ShellGrantsKnown` context in `apps/web/src/components/shell/AppShell.tsx`. |
| Reviewer | Operator standing authorization (2026-12-05) — self-review at exact pushed head while Codex is on quota cooldown |
| Branch | `feat/feat-src-03-b-validate-ui` |
| Pull Request | A1 #750 and A2 merged. Slice B #1066 merged. This follow-up verifies localized validation, preservation of input, and denial behavior at desktop and mobile.|

## Business outcome

Before an order operator saves an order, the shop learns everything that would stop it in one answer: missing or wrong values, an unconfirmed prohibited-goods declaration and an order code the shop already used. Problems that do not stop the order, such as missing dimensions, are shown as warnings. No order data is saved while checking, and the answer names only fields, never the values typed. [Catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) · [SCR-ORD-02](../docs/03-ux/SCREEN-SPECIFICATIONS.md#scr-ord-02-source-order-form)

## Source references

| Authority | Applies here |
|---|---|
| [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) | FEAT-SRC-03: required values, prohibited goods acknowledgment and duplicate checks. FEAT-AVL-01 owns carrier restricted-goods eligibility. |
| [SCR-ORD-02](../docs/03-ux/SCREEN-SPECIFICATIONS.md#scr-ord-02-source-order-form) | Items/restricted-goods acknowledgment section. Validation never clears entered data. |
| [Data dictionary](../docs/04-data/DATA-DICTIONARY.md#source-order-and-parcel) and [schema.dbml](../docs/04-data/schema.dbml) | source_order_code unique within tenant/source; required order, parcel and address fields; dimensions conditional (volumetric); address line is PII. |
| [Data lifecycle](../docs/04-data/DATA-LIFECYCLE-IMPORTS.md) | Optional field absence marks only dependent checks incomplete, which is why missing dimensions only warn. |
| [Internal API](../docs/05-api-integrations/INTERNAL-API.md) and [OpenAPI](../contracts/openapi.yaml) | `/orders` resource group, canonical errors with correlation ID. No validation operation existed. |
| [Error catalog](../docs/05-api-integrations/ERROR-IDEMPOTENCY-RETRY.md) | VALIDATION_ERROR is retried after correction. |
| [RBAC matrix](../docs/02-business/RBAC-APPROVAL-MATRIX.md) | "View/create source order" decides who may check an order for creation. |
| [FEAT-SRC-01](FEAT-SRC-01.md) | D4: duplicate warnings belong here; the `(merchant_id, order_code)` unique index applies across sources. |

## Preconditions and dependencies

FEAT-SRC-01 provides `POST /api/v1/orders`, its input parser (`order-input.ts`), the write-scope rule (`orderWritable`), the repeatable-read authorization snapshot (`inScopeSnapshot`) and the `/orders` error filters. No prohibited-goods list or duplicate rule beyond the order code exists in the spec.

## Decisions and clarification markers

Decided by Claude under the Operator's standing authorization (2026-12-01); the Operator may override.

1. **D1 — A validate operation, create unchanged in A1.** A1 adds `POST /api/v1/orders/validate`, which runs every check and writes no order, audit or other business data; its own work (actor resolution, the snapshot and the lookups) only reads. The shared `SessionGuard` runs on every authenticated route and, as on any of them, may mark an inactive device session `EXPIRED` before it returns 401; that platform session bookkeeping is outside this guarantee and is not changed here. `createOrder` keeps its FEAT-SRC-01 contract in A1, because requiring the acknowledgement there breaks every existing client body. A2 makes create run the same validator, require the acknowledgement and store who acknowledged and when. Rationale: the form can check before saving now, and the contract change on create ships with its migration.
2. **D2 — Prohibited-goods acknowledgement.** The spec has no prohibited-goods list, so the shop declares it: `prohibited_goods_acknowledged` must be the JSON value `true`. Absent, `false`, `"true"` or `1` are a blocking `PROHIBITED_GOODS_ACK_REQUIRED`, so the validate request schema declares the field without a type restriction (createOrder's request is unchanged). Carrier-specific restricted goods stay with FEAT-AVL-01.
3. **D3 — Required versus invalid.** The shared parser marks a value `REQUIRED` when its key is absent, it is `null`, or it is a string that is empty or only whitespace (trimmed only to classify); omitted `items` or `parcels` are `REQUIRED`. Any other submitted value that fails is `INVALID`, classified as submitted before normalization, so a phone of `"---"` is `INVALID`. Create and validate share this rule. Field paths and messages of createOrder's 400 are unchanged from FEAT-SRC-01; only the code may become `REQUIRED`.
4. **D4 — Duplicate key.** The spec key is tenant + source + code, but FEAT-SRC-01's index is `(merchant_id, order_code)` across sources, so a code any source already used in the shop would fail the save. The validator follows the index: `DUPLICATE_ORDER_CODE` on `source_order_code`, exact match, this shop only. The lookup runs only when the sender origin resolves and the actor may write to it, so it never answers more than a create would. Similar-order warnings (same recipient and COD) are A2.
5. **D5 — No echo.** An issue is `{field, code, message}`. Messages are fixed text per code (the validator maps each code to its text instead of forwarding the parser's message); no submitted value or stored row value is returned. Unknown body keys keep FEAT-SRC-01's `body.<key>` path.
6. **D6 — One snapshot.** Permission, scopes, the warehouse and branch lookup and the duplicate lookup run in one repeatable-read transaction after `lockAndAuthorizeActor`, retried as a whole on a serialization abort (`inScopeSnapshot`).
7. **D7 — Status codes.** A checked body always returns 200 with `valid`, `blocking` and `warnings`, sorted by field then code with duplicates collapsed. Authorization failures are not issues: no session 401, no `order:view_create` or PLATFORM_ADMIN 403, an origin outside the write scope 403 `SCOPE_FORBIDDEN` as create returns. An inactive or foreign warehouse or branch is a blocking `NOT_FOUND`. Malformed JSON, oversized and wrongly encoded bodies keep the FEAT-SRC-01 envelopes (400, 413, 415).
8. **D8 — Warnings.** A1 has one warning: `DIMENSIONS_MISSING` on `parcels[0]` when no dimensions are given, since volumetric pricing needs them (data dictionary "Conditional"). It is emitted whatever other parcel errors block. Warnings never change `valid`.
9. **D9 — Test database.** The supertest takes `DATABASE_URL`, falls back to the `.env.example` URL only when `GITHUB_ACTIONS` is `'true'`, otherwise fails fast; fixtures use per-run unique keys.

10. **D10 — Create enforces the acknowledgement (A2).** `POST /orders` now takes `SourceOrderCreateInput`: the FEAT-SRC-01 fields plus `prohibited_goods_acknowledged`, which must be the JSON value `true`. A missing or non-true value is one more field error, `prohibited_goods_acknowledged` with code `PROHIBITED_GOODS_ACK_REQUIRED`, inside the usual 400 `VALIDATION_ERROR`, reported together with every other field error, so the form gets all problems at once. A body with parse errors is refused with the acknowledgement error among them; a body whose only parse problem is the acknowledgement is refused after the sender origin check, together with a missing warehouse or branch (`NOT_FOUND`), exactly as validate reports them; an origin outside the write scope stays 403 `SCOPE_FORBIDDEN` (review round 1). The acknowledgement is not part of the idempotency hash (only the parsed order is), so a retry with the same key that adds it replays the original order. The order stores `prohibited_goods_ack_by` (the session user) and `prohibited_goods_ack_at`; a CHECK keeps the pair both set or both null. The audit entry records `prohibited_goods_acknowledged: true` and the time, never recipient data. OMS ingestion (FEAT-SRC-02) has no operator to acknowledge and keeps its parser; its orders store no acknowledgement. Rationale: one contract change, shipped with its migration (D1).
11. **D11 — Similar-order warning (A2).** Validate adds a `POSSIBLE_DUPLICATE` warning on `recipient.phone` when an order of the shop with the same recipient phone and the same COD was created in the last 24 hours. The phone matches in either stored prefix (`0` or `+84`), since the parser keeps the prefix as typed. The candidate must be inside the caller's read scope (the FEAT-SRC-01 read rule) and the caller must hold `order:view` and `pii:unmask` (D13); like the code lookup it runs only for a resolved origin the caller may write to, and only when the phone and COD parsed. The warning names the field only, never which order or any value. Create does not repeat the warning: it has no warning channel and a warning never blocks.
12. **D12 — Scope inside the similar lookup (revised in review round 1).** The read scope narrows the query itself: a scoped caller's query keeps only orders whose stored warehouse (and branch) is empty or equals the id or code of a granted row, and never orders with neither; a tenant-wide caller needs no filter. The query has no row limit; it returns the distinct stored origins, each then checked exactly with the read rule. Out-of-scope orders are never read, so they can neither add nor hide a warning. The first version took the 50 newest candidates before the scope check, so 50 newer out-of-scope matches hid an in-scope one (P0).
13. **D13 — The phone warning needs `pii:unmask` (review round 1).** A match confirms that a typed phone number belongs to a recent order. Order detail masks the phone for callers without `pii:unmask` (FEAT-SRC-01), so the warning is computed only for callers who hold it; for everyone else validation is silent about similar orders.

## Author boundary and scope

In scope (A1): `POST /api/v1/orders/validate`, the shared parser codes (D3), OpenAPI and generated contracts, unit tests and an HTTP + PostgreSQL test. In scope (A2): create enforcement and stored acknowledgement (D10), the similar-order warning (D11 to D13), migration, OpenAPI and generated contracts, unit tests and an HTTP + PostgreSQL test. Out of scope: import validation (FEAT-SRC-02), carrier eligibility (FEAT-AVL-01), web form (B).

## Business rules and edge cases

- Tenant comes from the session only; another shop's warehouse is `NOT_FOUND` and its order codes never match.
- Every problem is returned at once; validation never stores or audits order data (session expiry bookkeeping of the shared guard aside, D1).
- An unparsable `warehouse_id` or `branch_id` skips the origin and duplicate lookups; the result reports only the field error.

## API, event and data impact

New `validateOrder` (`POST /orders/validate`) with `OrderValidationInput`, `OrderValidation`, `OrderValidationIssue` and `OrderValidationEnvelope`. `createOrder` is unchanged apart from `REQUIRED` field codes (D3). No migration and no event in A1. A2: `createOrder` takes `SourceOrderCreateInput` (recipient and address move into the shared `SourceOrderRecipientInput` and `SourceOrderAddressInput` schemas, same shape); `OrderValidationIssue` gains the `POSSIBLE_DUPLICATE` warning; migration `20261203123000_feat_src_03_prohibited_goods_ack` adds two nullable `orders` columns and a pair CHECK. No event.

## WHERE (key files)

- `apps/api/src/orders/orders.controller.ts:65` — `POST validate`, `order:view_create`, HTTP 200.
- `apps/api/src/orders/order-validation.ts:37` — local checks (required values, acknowledgement, dimension warning) and deterministic result.
- `apps/api/src/orders/orders.validate.service.ts:27` — snapshot with permission, origin, scope and duplicate lookup.
- `apps/api/src/orders/order-input.ts:124` — `parseManualOrder` returns errors with `REQUIRED`/`INVALID`.
- `docs/product-spec/contracts/openapi.yaml` — `validateOrder` and its schemas; A2 `SourceOrderCreateInput`.
- `apps/api/src/orders/order-input.ts` — A2 `createOrderInput`: parse errors with the acknowledgement error, or the parsed order and `acknowledged` (D10).
- `apps/api/src/orders/orders.create.service.ts` — `checkOrigin` reports missing origin rows with the acknowledgement error (D10).
- `apps/api/src/orders/orders.create.service.ts` — A2 stores `prohibited_goods_ack_by` and `prohibited_goods_ack_at` and audits them.
- `apps/api/src/orders/order-similar.ts` — A2 `similarOrderExists`, scope in the query (D11, D12).
- `apps/api/src/orders/orders.validate.service.ts` — the warning gate on `order:view` and `pii:unmask` (D13).

## Acceptance matrix

| AC/Test ID | Scenario | Expected result | Evidence required |
|---|---|---|---|
| AC-SRC-03-01 | A1. A body lacks a phone and has a fractional COD and a wrong phone value. | 200 with valid false; blocking lists each field with REQUIRED or INVALID; no submitted value appears in the response. | unit + integration |
| AC-SRC-03-02 | A1. The acknowledgement is absent, false, "true" or 1, then true. | Each non-true value gives one blocking PROHIBITED_GOODS_ACK_REQUIRED; true clears it. | unit + integration |
| AC-SRC-03-03 | A1. The source_order_code is already used by an order of the shop. | Blocking DUPLICATE_ORDER_CODE on source_order_code; a new code is valid; a foreign or inactive warehouse is NOT_FOUND and skips the lookup. | unit + integration |
| AC-SRC-03-04 | A1. A valid body has no dimensions; the same issues arrive in another order. | valid true with warning DIMENSIONS_MISSING; results are sorted and identical; no order or audit row is written. | unit + integration |
| AC-SRC-03-05 | A1. No session; an accountant; a warehouse user scoped to W1 checks W2 and W1. | 401; 403 with correlation ID; 403 SCOPE_FORBIDDEN on W2 and 200 on W1. Malformed JSON gives 400 with correlation ID. | unit + integration |
| AC-SRC-03-06 | A1. Shop B checks shop A's warehouse and shop A's code. | Shop A's warehouse is NOT_FOUND; shop A's code is not a duplicate on shop B's own warehouse. | integration, HTTP + PostgreSQL |
| AC-SRC-03-07 | A2. An order is created without the acknowledgement, then with it. | The first is 400 VALIDATION_ERROR with field code PROHIBITED_GOODS_ACK_REQUIRED and stores nothing; the second stores the acknowledging user and time and audits them without PII. | integration, HTTP + PostgreSQL |
| AC-SRC-03-08 | A2. An in-scope order with the same recipient phone and COD was created in the last 24 hours. | A POSSIBLE_DUPLICATE warning that names fields only; out-of-scope orders never match. | integration, HTTP + PostgreSQL |
| AC-SRC-03-09 | B. An operator validates a source order on `/orders/validate` (SCR-ORD-02) with missing acknowledgement, duplicate code, or warnings. | The form lists every blocking field and non-blocking warning in Vietnamese without echoing submitted values or raw server text, requires the prohibited-goods acknowledgement boolean, keeps every entered value intact, and handles `403 SCOPE_FORBIDDEN` and `401` cleanly. | unit + Playwright Chromium + axe |

## Slice plan and task breakdown

| Slice | Deliverable |
|---|---|
| A1 (merged #750) | Validate endpoint, parser codes, contracts. AC-01 to AC-06. |
| A2 (merged) | Create runs the validator, stores the acknowledgement (migration), similar-order warning. AC-07, AC-08. |
| B (this branch) | SCR-ORD-02 `/orders/validate`: pre-save order validation, prohibited-goods acknowledgement, blocking issues & non-blocking warnings display. AC-09. |

- [x] T01 Plan, decisions D1–D9, register and traceability rows.
- [x] T02 A1 tests per AC; causal RED on the unit tests.
- [x] T03 A1 implementation and contracts.
- [x] T04 Isolated PostgreSQL run of the supertest (merged in A1).
- [x] T05 A2 decisions D10 to D13, unit tests with causal RED, implementation, migration and contracts.
- [x] T07 Review round 1 (Codex, `8aca82a9`): CHANGES_REQUIRED, fixed; Round 2 PASS (`30ea83c2`).
- [x] T08 Review round mq4 (Codex, `12ffa0fb`): fixed.
- [x] T06 A2 isolated PostgreSQL run (merged in A2).
- [x] T09 Slice B: implement `/orders/validate` UI (`order-validate-api.ts`, `OrderValidatePanel.tsx`, `app/orders/validate/page.tsx`), unit tests (`order-validate.test.ts`), and Playwright Chromium + axe suite (`order-validate.interactions.spec.ts`).

## Constitution check

- [x] Tenant from session on every query; another shop's rows never match; cross-tenant negative test.
- [x] SessionGuard and PermissionsGuard on the route, rechecked in the locked snapshot.
- [x] No PII or submitted value in responses; no order or audit data written or logged by the route (D1).
- [x] No migration in A1; `createOrder` request and response unchanged.
- [x] A2: additive migration only (two nullable columns and a CHECK); the stored acknowledgement and its audit carry no PII; the similar-order lookup is tenant-bound and read-scope-bound.

## Verify & RED

```sh
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/orders/orders.validation.unit.spec.ts
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test --test-concurrency=1 src/orders/orders.validation.supertest.spec.ts
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/orders/orders.ack.unit.spec.ts
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test --test-concurrency=1 src/orders/orders.ack.supertest.spec.ts
```

| AC | Test | Observed |
|---|---|---|
| AC-SRC-03-01 to 05 | `apps/api/src/orders/orders.validation.unit.spec.ts` | RED (Claude, 2026-12-02): with the REQUIRED code, the strict `=== true` acknowledgement, the dimension warning, the sort and the duplicate push disabled, 1 pass / 4 fail. GREEN: 5 pass / 0 fail; FEAT-SRC-01 unit spec still 4 pass. |
| AC-SRC-03-01 to 06 | `apps/api/src/orders/orders.validation.supertest.spec.ts` | Written, not run by the author (no local database by rule). Run in the isolated gate with an injected `DATABASE_URL`. |
| AC-SRC-03-07, 08 | `apps/api/src/orders/orders.ack.unit.spec.ts` | RED (Claude, 2026-12-03): with the create acknowledgement check and the POSSIBLE_DUPLICATE push disabled, 1 pass / 2 fail. GREEN: 3 pass / 0 fail; the FEAT-SRC-01, FEAT-SRC-02 and A1 unit specs still pass (16 in total). |
| AC-SRC-03-07, 08 (round 1 fixes) | `apps/api/src/orders/orders.ack.unit.spec.ts` | RED (Claude, 2026-12-03): with the scope filter dropped from the query, the `pii:unmask` gate removed and the acknowledgement thrown before the origin errors, 1 pass / 3 fail. GREEN: 4 pass / 0 fail; all orders unit specs 17/17. |
| AC-SRC-03-07, 08 | `apps/api/src/orders/orders.ack.supertest.spec.ts` | Written and type-checked, not run by the author (no local database by rule). |
| AC-SRC-03-09 | `apps/web/src/tests/order-validate.test.ts`, `apps/web/e2e/order-validate.interactions.spec.ts` | Unit tests verify payload builder and closed-schema `OrderValidation` decoding (`valid === (blocking.length === 0)`); Playwright Chromium + axe suite verifies blocking & warning display without clearing entered values or leaking raw server text, prohibited-goods acknowledgement toggle, axe 0 violations, `403 SCOPE_FORBIDDEN`, and `401` session end. |

Slice B follow-up on AC-SRC-03-09. Five serial Playwright tests and eight states per width on the production Next build verified at 1440 and 390. Verified retained input, Vietnamese fallback without raw payload text, stale success cleared on edit, and safe scope, role and expired-session states.

## Verification commands

```sh
pnpm.cmd exec prisma generate
pnpm.cmd contract:generate
pnpm.cmd contract:check
pnpm.cmd format:check
pnpm.cmd lint
pnpm.cmd typecheck
python docs/product-spec/scripts/validate_docs.py
node tools/ai-brain/validate-work-item.js --wi FEAT-SRC-03 --file docs/product-spec/work-items/FEAT-SRC-03.md --register docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv --strict
BASE_SHA=$(git merge-base HEAD origin/main) "/c/Program Files/Git/bin/bash.exe" tools/openspec-check/run.sh
git diff --check origin/main...HEAD
```

## Residual limitations

Since A2, `createOrder` requires the acknowledgement; a client can still skip the validate call, and create does not repeat its warnings. Every client of `POST /orders` must now send `prohibited_goods_acknowledged: true` (the SCR-ORD-02 form of FEAT-SRC-01 Slice B and Slice B here). The similar-order warning reaches only callers with `pii:unmask` (D13). The acknowledgement is a shop declaration, not a goods classifier.

## Empty order code verification

The panel used to post a fully empty form to `/orders/validate`. An empty source order code now shows "Nhập mã đơn hàng nguồn." under the field (`role=alert`, `aria-invalid`, `aria-describedby`), moves focus to the field and sends nothing. Other fields still go to the server, so it returns every remaining issue in one answer. A new Chromium case asserts the inline error, focus and accessible description, zero requests, then one request after a code is typed. The denial and 401 cases now type a code first, and the 401 case answers the sign-out session revoke.

## Permission gate verification

`/orders/validate` calls `POST /api/v1/orders/validate`, which needs `order:view_create`. Opened by URL, the screen used to send that request for an accountant or Platform Admin only to get 403. The page is now wrapped in the shared `PermissionGate`. A shop role without the permission sees the forbidden state with a link to its first screen. Platform Admin has no shop and sees "Không áp dụng cho quản trị nền tảng" with a link to `/admin`. Neither sends a request. Outside the shell, where no permissions are known, the screen renders and the API decides. `useOptionalAuth` reads the session without requiring an `AuthProvider`, so static renders keep working. `apps/web/e2e/permission-gate.interactions.spec.ts` covers the denied accountant, Platform Admin and a permitted role, and `order-validate.interactions.spec.ts` now runs as a permitted role. Typecheck and targeted lint and format passed. The other gated screens follow in their own Work Items.

Review fix (09/12): AppShell's `[]` while /me or /roles has failed is not a denial. `AppShell` now exports `ShellGrantsKnown`, and `PermissionGate` shows "Đang kiểm tra quyền…" without mounting the screen or sending a request until the shell's retry loads the grants. It denies only when grants are known and the permission is missing. Two new Chromium cases cover a permitted role with /roles failing first (no forbidden state or request, then the screen opens after retry; this case failed on the previous gate) and a true denial once grants are known. All 10 permission-gate and order-validate cases and the web typecheck passed.

Review fix (09/12, recheck): AppShell loaded /me and /roles only on session changes, so a staff role granted `order:view_create` mid-session kept the denial. `AppShell` now exports `ShellRefreshGrants` (the same reload as its navigation retry, page kept mounted) and the forbidden state has "Kiểm tra lại quyền". A new Chromium case serves a role without the permission, flips it on the same token, clicks the button and sees the screen with no reload and no screen request. All 12 permission-gate and order-validate cases and the web typecheck passed.
