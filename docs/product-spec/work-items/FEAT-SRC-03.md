# FEAT-SRC-03 — Validate a source order before it is saved

## Control

| Field | Value |
|---|---|
| Work Item ID | `FEAT-SRC-03` |
| Feature ID | `FEAT-SRC-03` |
| Status | `IN_PROGRESS` |
| Delivery order | 41, S03, Orders, addresses and quotes |
| Dependencies | Registered prerequisite `TASK-FOUND-04` (MERGED). Extends the merged `FEAT-SRC-01` orders module (`6ccd8ad0`). Uses merged `FEAT-RBAC-01`, `FEAT-RBAC-02` scopes, `FEAT-WH-01` warehouses and `FEAT-ORG-02` branches. Does not depend on the in-flight `FEAT-AVL-01` or `FEAT-ADR-01` branches. |
| Assigned author | `CLAUDE` |
| Difficulty | `L3` |
| Reuse Decision | `IN_REPO` |
| Risk | HIGH. Validation decides whether an order with recipient PII and COD can be saved, and a duplicate lookup must not reveal another shop's orders. |
| Allowed paths | `apps/api/src/orders/**`, `apps/api/package.json`, `docs/product-spec/contracts/openapi.yaml`, `packages/contracts/src/openapi.ts`, `packages/contracts/src/index.ts`, this Work Item, its register row and its TRACEABILITY row. A2 adds `prisma/schema.prisma` and one additive migration. |
| Reviewer | Codex, fresh cross-family review of the exact implementation head |
| Branch | `feat/feat-src-03-a1` |
| Pull Request | Pending. Proposed title `[FEAT-SRC-03] Plan + Slice A1: shop users validate a source order before saving it`. |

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

## Author boundary and scope

In scope (A1): `POST /api/v1/orders/validate`, the shared parser codes (D3), OpenAPI and generated contracts, unit tests and an HTTP + PostgreSQL test. Out of scope: create enforcement and stored acknowledgement (A2), similar-order warnings (A2), import validation (FEAT-SRC-02), carrier eligibility (FEAT-AVL-01), web form (B).

## Business rules and edge cases

- Tenant comes from the session only; another shop's warehouse is `NOT_FOUND` and its order codes never match.
- Every problem is returned at once; validation never stores or audits order data (session expiry bookkeeping of the shared guard aside, D1).
- An unparsable `warehouse_id` or `branch_id` skips the origin and duplicate lookups; the result reports only the field error.

## API, event and data impact

New `validateOrder` (`POST /orders/validate`) with `OrderValidationInput`, `OrderValidation`, `OrderValidationIssue` and `OrderValidationEnvelope`. `createOrder` is unchanged apart from `REQUIRED` field codes (D3). No migration and no event in A1.

## WHERE (key files)

- `apps/api/src/orders/orders.controller.ts:65` — `POST validate`, `order:view_create`, HTTP 200.
- `apps/api/src/orders/order-validation.ts:37` — local checks (required values, acknowledgement, dimension warning) and deterministic result.
- `apps/api/src/orders/orders.validate.service.ts:27` — snapshot with permission, origin, scope and duplicate lookup.
- `apps/api/src/orders/order-input.ts:124` — `parseManualOrder` returns errors with `REQUIRED`/`INVALID`.
- `docs/product-spec/contracts/openapi.yaml` — `validateOrder` and its schemas.

## Acceptance matrix

| AC/Test ID | Scenario | Expected result | Evidence required |
|---|---|---|---|
| AC-SRC-03-01 | A1. A body lacks a phone and has a fractional COD and a wrong phone value. | 200 with valid false; blocking lists each field with REQUIRED or INVALID; no submitted value appears in the response. | unit + integration |
| AC-SRC-03-02 | A1. The acknowledgement is absent, false, "true" or 1, then true. | Each non-true value gives one blocking PROHIBITED_GOODS_ACK_REQUIRED; true clears it. | unit + integration |
| AC-SRC-03-03 | A1. The source_order_code is already used by an order of the shop. | Blocking DUPLICATE_ORDER_CODE on source_order_code; a new code is valid; a foreign or inactive warehouse is NOT_FOUND and skips the lookup. | unit + integration |
| AC-SRC-03-04 | A1. A valid body has no dimensions; the same issues arrive in another order. | valid true with warning DIMENSIONS_MISSING; results are sorted and identical; no order or audit row is written. | unit + integration |
| AC-SRC-03-05 | A1. No session; an accountant; a warehouse user scoped to W1 checks W2 and W1. | 401; 403 with correlation ID; 403 SCOPE_FORBIDDEN on W2 and 200 on W1. Malformed JSON gives 400 with correlation ID. | unit + integration |
| AC-SRC-03-06 | A1. Shop B checks shop A's warehouse and shop A's code. | Shop A's warehouse is NOT_FOUND; shop A's code is not a duplicate on shop B's own warehouse. | integration, HTTP + PostgreSQL |
| AC-SRC-03-07 | A2. An order is created without the acknowledgement, then with it. | The first is 400 PROHIBITED_GOODS_ACK_REQUIRED and stores nothing; the second stores the acknowledging user and time and audits them without PII. | integration, HTTP + PostgreSQL |
| AC-SRC-03-08 | A2. An in-scope order with the same recipient phone and COD was created in the last 24 hours. | A POSSIBLE_DUPLICATE warning that names fields only; out-of-scope orders never match. | integration, HTTP + PostgreSQL |
| AC-SRC-03-09 | B. An operator fills SCR-ORD-02 with problems and saves. | The form marks blocking fields, shows warnings, requires the acknowledgement and keeps every entered value. | e2e, browser + live API |

## Slice plan and task breakdown

| Slice | Deliverable |
|---|---|
| A1 (this branch) | Validate endpoint, parser codes, contracts. AC-01 to AC-06. |
| A2 | Create runs the validator, stores the acknowledgement (migration), similar-order warning. AC-07, AC-08. |
| B | SCR-ORD-02 acknowledgement and issue display. AC-09. |

- [x] T01 Plan, decisions D1–D9, register and traceability rows.
- [x] T02 A1 tests per AC; causal RED on the unit tests.
- [x] T03 A1 implementation and contracts.
- [ ] T04 Isolated PostgreSQL run of the supertest (controller gate), cross-family review.

## Constitution check

- [x] Tenant from session on every query; another shop's rows never match; cross-tenant negative test.
- [x] SessionGuard and PermissionsGuard on the route, rechecked in the locked snapshot.
- [x] No PII or submitted value in responses; no order or audit data written or logged by the route (D1).
- [x] No migration in A1; `createOrder` request and response unchanged.

## Verify & RED

```sh
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/orders/orders.validation.unit.spec.ts
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test --test-concurrency=1 src/orders/orders.validation.supertest.spec.ts
```

| AC | Test | Observed |
|---|---|---|
| AC-SRC-03-01 to 05 | `apps/api/src/orders/orders.validation.unit.spec.ts` | RED (Claude, 2026-12-02): with the REQUIRED code, the strict `=== true` acknowledgement, the dimension warning, the sort and the duplicate push disabled, 1 pass / 4 fail. GREEN: 5 pass / 0 fail; FEAT-SRC-01 unit spec still 4 pass. |
| AC-SRC-03-01 to 06 | `apps/api/src/orders/orders.validation.supertest.spec.ts` | Written, not run by the author (no local database by rule). Run in the isolated gate with an injected `DATABASE_URL`. |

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

Until A2, `createOrder` does not require the acknowledgement and a client can skip validation. Duplicate detection covers the order code only; similar orders arrive in A2. The acknowledgement is a shop declaration, not a goods classifier.
