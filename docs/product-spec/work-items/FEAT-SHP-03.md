# FEAT-SHP-03 — An operator sends many shipment drafts to the carrier in one request and gets one outcome per row

## Control

| Field | Value |
|---|---|
| Work Item ID | `FEAT-SHP-03` |
| Feature ID | `FEAT-SHP-03` |
| Status | `IN_PROGRESS` |
| Delivery order | 54, S04, Shipment, pickup and labels |
| Dependencies | Registered prerequisite `TASK-FOUND-04` (MERGED). Builds on merged `FEAT-SHP-02` A1 (create command, reconcile before retry) and `FEAT-SHP-01` A1 drafts and their route-scoped body reader. The 4-digit test manifest name needs `TASK-AI-273` (#795) on main. |
| Assigned author | `CLAUDE` |
| Difficulty | `L2` |
| Reuse Decision | `IN_REPO` |
| Risk | HIGH. One request books many real parcels with COD; a batch answer that hides which rows were booked invites a resend that books some of them twice. |
| Allowed paths | `apps/api/src/shipment-create/shipment-bulk-create*`, `apps/api/src/shipment-create/shipment-create.controller.ts`, `apps/api/src/shipment-create/shipment-create.module.ts`, `apps/api/src/shipment-create/shipment-create-fixture.test.ts`, `apps/api/test-manifest/1260-shipment-bulk-create.txt`, `prisma/schema.prisma`, `prisma/migrations/20261204160000_feat_shp_03_bulk_create/**`, `docs/product-spec/contracts/openapi.yaml`, `packages/contracts/src/openapi.ts`, `packages/contracts/src/index.ts`, this Work Item, its register row and its TRACEABILITY row. |
| Reviewer | Codex, fresh cross-family review of the exact implementation head |
| Branch | `feat/feat-shp-03-a1` |
| Pull Request | Pending. Proposed title `[FEAT-SHP-03] Operators send many shipment drafts to the carrier at once with one outcome per row (Slice A1)`. |

## Business outcome

An order operator selects several saved drafts and sends them to the carrier in one action. The answer lists every row in the order sent: the row's create command and its state (created with a waybill, failed, still running or outcome unknown), or the reason the row was refused and nothing was sent for it. There is never a single "batch failed" or "batch succeeded" that leaves the operator guessing which parcels were booked, and resending the same request never books a row twice. [Catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) · [Information architecture](../docs/03-ux/INFORMATION-ARCHITECTURE.md)

## Source references

| Authority | Applies here |
|---|---|
| [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) | FEAT-SHP-03: per-row outcome; no all-or-nothing ambiguity. |
| [Information architecture](../docs/03-ux/INFORMATION-ARCHITECTURE.md) | Bulk selection/action with per-item outcome. |
| [FEAT-SHP-02](FEAT-SHP-02.md) | The create command each row runs: claim before call, reconcile before retry, one command per draft. |
| [Business rules](../docs/02-business/BUSINESS-RULES-DECISION-TABLES.md#shipment-commands) | BR-IDEM-01 (one key names one command), BR-IDEM-02 (lookup before retry). |
| [Error and idempotency](../docs/05-api-integrations/ERROR-IDEMPOTENCY-RETRY.md) | Store tenant, operation, key and request hash; never blind-retry a create with unknown outcome. |
| [RBAC matrix](../docs/02-business/RBAC-APPROVAL-MATRIX.md) | "Create/update shipment": `shipment:create_update`. |

## Preconditions and dependencies

FEAT-SHP-02 A1 is merged: `POST /shipment-drafts/{id}/create` and `ShipmentCreateService.create`. No bulk route, batch record or per-row report exists. The production carrier gateway still refuses every carrier (FEAT-SHP-02 D6), so in production every row is refused with `CARRIER_UNSUPPORTED` until an adapter lands.

## Decisions and clarification markers

Decided by Claude under the Operator's standing authorization (2026-12-01); the Operator may override.

1. **D1: Rows are FEAT-SHP-02 commands.** A row is `{draft_id, version, carrier_account_id}` and runs through `ShipmentCreateService.create` unchanged, under the Idempotency-Key `bulk-<batch id>-<row index>`. Every row keeps that command's checks and guarantees (write scope, account use, capability, claim before call, conditional outcome, reconcile before retry, one command per draft). No second create path exists.
2. **D2: Validation is all or nothing, execution is per row.** The body is `{rows: [...]}` with 1 to 20 rows; unknown fields, a malformed row or a draft listed twice (`DUPLICATE_DRAFT`) is a 400 listing every problem (`rows[i].field`), and nothing is recorded or sent. A well-formed batch never answers with a single failure: each row reports its own outcome.
3. **D3: Size and pace.** At most 20 rows (CHECK `row_count BETWEEN 1 AND 20`), run four at a time. A row may wait on the 20 s carrier deadline and, on a replay, on a lookup and a retry, so the batch is kept small; a background job with progress is A2.
4. **D4: Row outcomes.** `COMMAND` carries the command view (status, attempt, waybill, failure code, next action). `REJECTED` carries the single create's refusal, rebuilt from known keys only (status, code, message, retryable, next action, field codes, current version on `VERSION_CONFLICT`; 401 `SESSION_INVALID` says `LOGIN`); a refusal is `REJECTED` only when no command exists under the row's key (looked up in the session shop after the refusal), so nothing was sent for that row. A refusal on a replay of a row whose command was already sent (FEAT-SHP-02 checks write scope and, before reconcile, the account grant again, so `ACCOUNT_NOT_USABLE`, `SCOPE_FORBIDDEN` or 404 can come after a carrier call) is `NOT_CONFIRMED` carrying that refusal: the carrier may have booked it and the operator cannot follow it up under this access. If that lookup fails the row is `NOT_CONFIRMED` with `ROW_NOT_CONFIRMED`. Anything else (a 5xx or a non-canonical error) is `NOT_CONFIRMED` with `ROW_NOT_CONFIRMED`, retryable, `next_action: REPEAT_BATCH`, and one structured log naming only the exception class. A summary counts every row exactly once (`created`, `create_failed`, `outcome_unknown`, `creating`, `rejected`, `not_confirmed`, `total`).
5. **D5: Batch idempotency.** `shipment_bulk_create_batches` stores the shop, the key (16 to 128), the SHA-256 of the normalised rows in order, the row count and the creator; `(merchant_id, idempotency_key)` is unique. The batch row and its audit are written in one repeatable-read snapshot after `lockAndAuthorizeActor`; a P2002 race on the key is retried once, so the loser replays. The same key with the same rows replays every row: rows with a command return or reconcile it (FEAT-SHP-02 D4), rows without one are checked again. The same key with other rows is 409 `IDEMPOTENCY_CONFLICT` and nothing runs. Row outcomes are not stored; the commands are the record.
6. **D6: Authorization.** The shop session check (403 before anything) and `shipment:create_update` guard the route; the batch snapshot re-checks the permission with locks. Each row is then authorised again by its command (draft scope, account grant). Another shop's draft is a row `REJECTED` with 404 `RESOURCE_NOT_FOUND`, exactly as the single create.
7. **D7: Route and transport.** `POST /api/v1/shipment-drafts/bulk-create` with `Idempotency-Key`. It sits under the FEAT-SHP-01 route-scoped body reader: repeated keys (`DUPLICATE_KEY`), fraction or exponent integers (`NON_INTEGER_NUMBER`), non-JSON and bodies over 16 KiB get the canonical envelope. Responses are 200 with `Cache-Control: private, no-store` and no ETag.
8. **D8: Audit.** `SHIPMENT_BULK_CREATE_REQUESTED` holds the batch id, row count and the correlation id only when it is a UUID. Each row's command writes its own FEAT-SHP-02 audit rows.

## Author boundary and scope

In scope (A1): the bulk route, batch idempotency record and migration, per-row outcome mapping and summary, OpenAPI and generated contracts, unit and HTTP + PostgreSQL tests. Out of scope: a background job with progress polling, a stored per-row report, CSV upload, carrier adapters and the web bulk action bar.

## Business rules and edge cases

- Tenant comes from the session only; every row is scoped by the session shop through its command.
- A draft appears at most once per batch; a draft that already has a command from another request is a row refused with `SHIPMENT_CREATE_EXISTS`.
- Rows are answered in request order with their index, whatever order they finished in.

## API, event and data impact

New `bulkCreateShipmentsFromDrafts` and schemas `ShipmentBulkCreate*`. Migration `20261204160000_feat_shp_03_bulk_create` adds `shipment_bulk_create_batches` with CHECKs on key length, hash format and row count. No outbox event.

## WHERE (key files)

- `apps/api/src/shipment-create/shipment-create.controller.ts:46` — route, shop session check first.
- `apps/api/src/shipment-create/shipment-bulk-create.service.ts:42` — rows hash, batch claim with one P2002 retry, row pool; `:72` permission, key and batch row; `:120` one row.
- `apps/api/src/shipment-create/shipment-bulk-create-policy.ts:26` — closed body; `:92` row key; `:104` refusal rebuild; `:154` summary.
- `prisma/migrations/20261204160000_feat_shp_03_bulk_create/migration.sql`.
- `docs/product-spec/contracts/openapi.yaml` — `/shipment-drafts/bulk-create`, `ShipmentBulkCreate*`.

## Acceptance matrix

| AC/Test ID | Scenario | Expected result | Evidence required |
|---|---|---|---|
| AC-SHP-03-01 | A1. A batch of two sendable drafts, a stale version and an unsupported carrier; the request is repeated. | 200; rows in order: CREATED, REJECTED VERSION_CONFLICT with current_version, CREATED, REJECTED CARRIER_UNSUPPORTED; summary 2 created, 2 rejected; one command per created row; the repeat returns the same rows with no carrier call. | unit + integration |
| AC-SHP-03-02 | A1. The carrier does not answer a row; the batch is repeated; the key is reused with other rows. | The row is COMMAND CREATE_OUTCOME_UNKNOWN with REMOTE_RECONCILIATION; the repeat looks it up and sends no create; other rows give 409 IDEMPOTENCY_CONFLICT and no command. | unit + integration |
| AC-SHP-03-03 | A1. A draft listed twice, a repeated JSON key, a fraction literal, too many or no rows, a missing key. | 400 DUPLICATE_DRAFT, DUPLICATE_KEY, NON_INTEGER_NUMBER, INVALID; no batch, no command, no carrier call. | unit + integration |
| AC-SHP-03-04 | A1. No session; a role without shipment:create_update; shop B sends shop A's draft. | 401; 403; 200 with the row REJECTED 404 RESOURCE_NOT_FOUND and no command in either shop. | integration, HTTP + PostgreSQL |
| AC-SHP-03-05 | A2. A larger batch runs as a background job with progress and a stored per-row report. | Progress readable while running; report kept after completion. | integration, HTTP + PostgreSQL |
| AC-SHP-03-06 | B. The order list's bulk action sends the selected drafts and shows each row's outcome and next action. | The screen freezes the key and rows, resends only the same batch, and lists every row. | e2e, browser + live API |

## Slice plan and task breakdown

| Slice | Deliverable |
|---|---|
| A1 (this branch) | Bulk route, batch idempotency, per-row outcome. AC-01 to AC-04. |
| A2 | Background job, progress, stored report. AC-05. |
| B | Bulk action bar with per-row outcome. AC-06. |

- [x] T01 Plan, decisions D1–D8, register and traceability rows.
- [x] T02 A1 tests per AC; causal RED on the unit tests.
- [x] T03 A1 implementation, migration and contracts.
- [ ] T04 Isolated PostgreSQL run of the supertests (controller gate), cross-family review.

## Constitution check

- [x] Tenant from session on every query; cross-tenant negative test.
- [x] Integer VND only; money is never read or written by the batch itself.
- [x] No PII in the batch row or its audit.
- [x] No row is sent twice: each row is one keyed FEAT-SHP-02 command, replayed on a repeat.
- [x] Additive migration.

## Verify & RED

```sh
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/shipment-create/shipment-bulk-create.unit.spec.ts
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test --test-concurrency=1 src/shipment-create/shipment-bulk-create.supertest.spec.ts
```

| AC | Test | Observed |
|---|---|---|
| AC-SHP-03-01, 02, 03 | `apps/api/src/shipment-create/shipment-bulk-create.unit.spec.ts` | RED (Claude, 2026-12-03): with a random suffix on the row key, the repeated-draft check disabled and every failed row reported REJECTED, 0 pass / 3 fail. GREEN: 3 pass / 0 fail. |
| AC-SHP-03-02 (review round 1) | `shipment-bulk-create.unit.spec.ts` › a refusal on a replay of a row that already has a command is never REJECTED | RED (Claude, 2026-12-03, at `e2565383`): replayed row whose command exists under its key, then `ACCOUNT_NOT_USABLE`, came back `REJECTED` and counted in `summary.rejected`; 3 pass / 1 fail. GREEN after the key lookup in the row's catch: 4 pass / 0 fail. |
| AC-SHP-03-01 to 04 | `apps/api/src/shipment-create/shipment-bulk-create.supertest.spec.ts` | Written, not run by the author (no local database by rule). Run in the isolated gate with an injected `DATABASE_URL`. |

## Verification commands

```sh
pnpm.cmd exec prisma generate
pnpm.cmd contract:generate
pnpm.cmd contract:check
pnpm.cmd format:check
pnpm.cmd lint
pnpm.cmd typecheck
python docs/product-spec/scripts/validate_docs.py
node tools/ai-brain/validate-work-item.js --wi FEAT-SHP-03 --file docs/product-spec/work-items/FEAT-SHP-03.md --register docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv --strict
BASE_SHA=$(git merge-base HEAD origin/main) "/c/Program Files/Git/bin/bash.exe" tools/openspec-check/run.sh
git diff --check origin/main...HEAD
```

## Review rounds

| Round | Head | Reviewer | Verdict | Findings and fixes |
|---|---|---|---|---|
| 1 | `e2565383` | Codex (cross-family) | CHANGES_REQUIRED | P1: a replay whose SHP-02 command was `CREATE_OUTCOME_UNKNOWN` and whose operator had lost the account grant got `ACCOUNT_NOT_USABLE` mapped to `REJECTED`, although the carrier may have booked it. Fixed: a refusal is `REJECTED` only when no command exists under the row's key; otherwise `NOT_CONFIRMED` with the refusal (D4). Same class covered: 403 scope and 404 on a replay. SHP-02 authorization unchanged. |
| 2 | pending | Codex (cross-family) | pending | |

## Residual limitations

The batch is synchronous and capped at 20 rows; there is no background job, progress or stored per-row report until A2. In production every row is refused with CARRIER_UNSUPPORTED until a carrier create adapter with confirmed evidence lands (FEAT-SHP-02 D6). `shipment_bulk_create_batches` is merchant-scoped in every query but not under an RLS policy.
