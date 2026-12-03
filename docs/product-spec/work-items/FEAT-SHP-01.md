# FEAT-SHP-01 — An operator prepares a versioned shipment draft from a source order

## Control

| Field | Value |
|---|---|
| Work Item ID | `FEAT-SHP-01` |
| Feature ID | `FEAT-SHP-01` |
| Status | `IN_PROGRESS` |
| Delivery order | 52, S04, Shipment, pickup and labels |
| Dependencies | Registered prerequisite `TASK-FOUND-04` (MERGED). Uses merged `FEAT-SRC-01` A1 source orders (`orders`, `order-scope.ts`), `FEAT-RBAC-01`/`FEAT-RBAC-02` permissions and scopes, `FEAT-WH-01` warehouses and `FEAT-ORG-02` branches. Does not depend on the unmerged `FEAT-QTE-01`, `FEAT-AVL-01` or `FEAT-ADR-02` branches. |
| Assigned author | `CLAUDE` |
| Difficulty | `L3` |
| Reuse Decision | `IN_REPO` |
| Risk | HIGH. A draft carries COD and declared value in VND and becomes the input of the carrier create command; a lost update would book the wrong parcel or COD. |
| Allowed paths | `apps/api/src/shipment-drafts/**`, `apps/api/src/app.module.ts`, `apps/api/src/body-parsers.ts`, `apps/api/package.json`, `apps/api/test-manifest/435-shipment-draft-versions.txt` (Slice A2a), `apps/api/test-manifest/1600-shipment-draft-discard.txt` (Slice A2b), `prisma/schema.prisma`, `prisma/migrations/20261202180000_feat_shp_01_shipment_drafts/**`, `prisma/migrations/20261204210000_feat_shp_01_discard_drafts/**` (Slice A2b), `docs/product-spec/contracts/openapi.yaml`, `packages/contracts/src/openapi.ts`, `packages/contracts/src/index.ts`, this Work Item, its register row and its TRACEABILITY row. |
| Reviewer | Codex, fresh cross-family review of the exact implementation head |
| Branch | `feat/feat-shp-01-a2b-discard-list` |
| Pull Request | A1 #749 and A2a #806 merged. A2b pending, proposed title `[FEAT-SHP-01] Slice A2b: discard a shipment draft and list the drafts of one order`. |

## Business outcome

An order operator turns a saved source order into a shipment draft: the parcel, COD, declared value, fee payer and note are copied from the order and can be corrected before a carrier is chosen. Every save is a new numbered version, earlier versions are kept unchanged, and a save based on an outdated version is refused, so two people editing the same draft never silently overwrite each other. A double click or retry never creates a second draft. [Catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) · [SCR-SHIP-01](../docs/03-ux/SCREEN-SPECIFICATIONS.md#scr-ship-01-shipment-detail)

## Source references

| Authority | Applies here |
|---|---|
| [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) | FEAT-SHP-01: versioned draft linked to source order. FEAT-SHP-02 owns the carrier create command and waybill. |
| [State machines](../docs/02-business/STATE-MACHINES.md#shipment) | Shipment starts in `DRAFT`; `DRAFT → CREATING` belongs to the create command (later slice / FEAT-SHP-02). |
| [Business rules](../docs/02-business/BUSINESS-RULES-DECISION-TABLES.md#shipment-commands) | BR-IDEM-01 (create key per tenant and source order lineage), BR-SHP-01 (edits constrained by status), BR-SHP-02 (price-affecting edits requote, deferred with quotes). |
| [Internal API](../docs/05-api-integrations/INTERNAL-API.md) | `/shipments` group, integer VND, Idempotency-Key on commands, canonical errors with correlation ID, version field for optimistic concurrency on editable aggregates. |
| [Error and idempotency](../docs/05-api-integrations/ERROR-IDEMPOTENCY-RETRY.md#idempotency) | Same key and request returns the existing result; same key and another request is `IDEMPOTENCY_CONFLICT`. |
| [RBAC matrix](../docs/02-business/RBAC-APPROVAL-MATRIX.md) | "Create/update shipment": owner, ops manager, order operator A; CS S; Ship Dễ operator S (seeded `shipment:create_update`). |
| [Domain model](../docs/04-data/DOMAIN-MODEL-ERD.md) and [data dictionary](../docs/04-data/DATA-DICTIONARY.md#shipment) | SOURCE_ORDER fulfils SHIPMENT; integer VND; weight in grams. |

## Preconditions and dependencies

`orders` holds FEAT-SRC-01 manual orders and legacy Pancake rows; `order-scope.ts` provides `inScopeSnapshot`, `orderScopes`, `orderOrigin`, `orderInScope` and `orderWritable`. The legacy `shipments` table needs a carrier account and tracking code, so it cannot hold a draft that has no carrier yet. `shipment:create_update` is seeded for OWNER and OPS_CSKH.

## Decisions and clarification markers

Decided by Claude under the Operator's standing authorization (2026-12-01); the Operator may override.

1. **D1 — Own tables.** A1 adds `shipment_drafts` (one row per draft: order link, status, current version, create key) and `shipment_draft_versions` (one immutable row per saved version with the full content). Rationale: the legacy `shipments` row requires carrier, account and tracking code; a draft has none until the create command. The create command (later) reads the current version and records which version it booked.
2. **D2 — Immutable history.** Each save inserts version `n+1`; a database trigger rejects any `UPDATE` of a version row, and `(draft_id, version)` is unique. The draft row only moves its `version` pointer. GET returns the current version; listing older versions is A2.
3. **D3 — Optimistic version.** PATCH carries `version` (the version the editor started from). A stale value returns 409 `VERSION_CONFLICT` with `current_version`; the claim is a conditional update on `(id, merchant_id, version, status='DRAFT')` inside the repeatable-read snapshot, so of two concurrent saves from the same version exactly one wins. A current-version PATCH whose values all equal the stored ones is 400 `VALIDATION_ERROR` (`NO_CHANGES`) and writes no version or audit row, so a no-op never makes another editor stale. The OpenAPI 409 schemas declare `current_version` (VERSION_CONFLICT) and `draft_id` (SHIPMENT_DRAFT_EXISTS), and the PATCH schema requires at least one content field, as the runtime does.
4. **D4 — Idempotency.** The create key (16–128 chars) is stored on the draft, unique per shop, with no expiry (BR-IDEM-01 lineage). The hash covers the parsed input (note NFC-normalised, not trimmed). Same key and body returns the draft (201); another body returns 409 `IDEMPOTENCY_CONFLICT`. The key, the order's write scope and the open draft are read in one repeatable-read snapshot, after the permission and scope check, so a replay is authorised exactly like a first create and a concurrent identical create is either seen by key (201 replay) or surfaces as P2002; a P2002 race is retried once, then 409. On a changed-body retry the scope check covers the requested order only: 404/403 for it come first, then IDEMPOTENCY_CONFLICT, which reveals only that the key is taken in the same shop, never the earlier draft's order or content.
5. **D5 — One open draft per order.** A partial unique index allows one `DRAFT` per `(merchant_id, order_id)`. A second create for the order under a new key returns 409 `SHIPMENT_DRAFT_EXISTS` with the existing `draft_id`. Split shipments arrive with multi-parcel orders.
6. **D6 — Content.** Content is parcel weight (g), optional dimensions (all three or none, enforced by a DB CHECK whose range branch also requires IS NOT NULL so a partial triple cannot pass as UNKNOWN), declared value VND, COD VND, fee payer and note. Create copies them from the order; the create body may override any of them, which lets a legacy order missing weight or payer get a draft. A merged content with weight below 1 g or no payer is a 400 field error. No recipient data is copied, so a draft holds no PII.
7. **D7 — Access and scope.** Every route requires `shipment:create_update` (guard, then rechecked with `lockAndAuthorizeActor` in the same repeatable-read snapshot that reads the order's scope). Read scope is the order read rule; writes need the order write rule (warehouse and branch grants, never `search:tenant_wide`). Foreign, missing, malformed and out-of-read-scope ids return the same 404; an order readable but not writable (tenant-wide search only, or no sender warehouse: none stored, or a stored code no shop warehouse resolves to) returns 403 `SCOPE_FORBIDDEN`. PLATFORM_ADMIN is refused. No denial audit row is written in A1; reads are not audited.
8. **D8 — Envelope and transport.** A route-scoped body reader for `/api/v1/shipment-drafts` (registered in `applyBodyParsers` before the global JSON parser) answers malformed JSON, a non-JSON media type or encoding with 400 and an oversized body (16 KiB) with 413, in the canonical envelope. Only POST and PATCH bodies are read; a body on GET is drained unread (413 past 16 KiB, 400 if the stream fails), because body-parser 2 skips only a finished stream; GET declares both. The request schemas state what the reader enforces: unknown fields rejected, a non-blank note, and dimensions all three or none (any one requires the other two, all integers or all null). The filter forwards `draft_id` and `current_version` only when they match the contract (UUID; integer 1..2^31-1), else `HTTP_ERROR`. The catch-all filter passes a 4xx payload through only when it is well formed, maps other 4xx to `HTTP_ERROR` and anything else to 503 `SERVICE_UNAVAILABLE` (retryable), and logs only the exception class. Responses are written with `Cache-Control: private, no-store` and no ETag, so a 304 cannot occur.
9. **D9 — Route.** `/api/v1/shipment-drafts` keeps drafts apart from `/shipments/{id}`, which will carry created shipments.
10. **D10 — Test database.** The supertest uses `DATABASE_URL`; it falls back to the `.env.example` URL only when `GITHUB_ACTIONS === 'true'`, and otherwise fails fast. Fixture keys are unique per run.
11. **D11 — Slice A2a: version history (recorded by Claude on 2026-12-03 under the Operator's standing authorization).** A2 is split. A2a adds `GET /api/v1/shipment-drafts/{id}/versions`, read-only, with no migration. Discard and the per-order draft list (A2b) change the draft status lifecycle, which FEAT-SHP-02 is extending at the same time (`CREATING` and later states, a new open-draft index); A2b follows once that lands, so the two do not race on one CHECK and one index. Rules: (a) the same snapshot, permission and order read rule as `getShipmentDraft`: permission and scopes are decided first, so a caller without `shipment:create_update` gets 403 before any input is judged; then `page` (1..100000, default 1) and `page_size` (1..200, default 50) as plain decimals, every bad one in one 400 without echoing values; then foreign, missing, malformed and out-of-read-scope ids are the same 404. (b) Versions come newest first, each with its full content, `created_by` and `created_at`; `meta` carries `page`, `page_size`, `total` and `current_version`. (c) BIGINT money outside 0..MAX_SAFE_INTEGER fails the request closed (503 via the filter) instead of rounding. (d) A path guard, registered after the tracking guard in `applyBodyParsers`, replaces an undecodable draft id (`%FF`) with a fixed unknown value, so detail and versions answer the guarded canonical 404 instead of Express's own 400 page. (e) Reads write no audit row, as in A1. (f) It reuses A1's `authorize` (the actor row lock), the rule `getShipmentDraft` already follows, so both reads of a draft decide access the same way.
12. **D12 — Slice A2b: discard and the per-order list (recorded by Claude on 2026-12-03 under the Operator's standing authorization).** FEAT-SHP-02's create states are on main, so A2b proceeds. (a) `POST /api/v1/shipment-drafts/{id}/discard` with exactly `{ "version": n }` moves `DRAFT → DISCARDED` in one repeatable-read snapshot: permission first, then the body, then the order read rule (one 404 for foreign, missing, malformed and out-of-scope ids) and the write rule (403 `SCOPE_FORBIDDEN`). (b) The claim is a conditional update on `(id, merchant_id, version, status='DRAFT')`, the same claim A1's save and FEAT-SHP-02's create command use, so of a concurrent discard, save and create exactly one wins; a stale `version` is 409 `VERSION_CONFLICT` with `current_version`; any status other than DRAFT or DISCARDED is 409 `SHIPMENT_NOT_EDITABLE`. (c) No Idempotency-Key: a draft already DISCARDED answers 200 with the draft again and writes no second audit row, so a retry is safe; the version precondition stops a discard based on content the operator never saw. (d) DISCARDED is final; the version pointer does not move and every version stays readable. Migration `20261204210000_feat_shp_01_discard_drafts` adds DISCARDED to the status CHECK and to the statuses the one-open-draft index leaves out, and the create's open-draft lookup excludes it (`RELEASED_STATUSES`), so the order is free for a new draft. (e) One `SHIPMENT_DRAFT_DISCARD` audit row holds the draft id, order id, version and a UUID-only correlation id. (f) `GET /api/v1/shipment-drafts?source_order_id=` lists every draft of one order in any status, newest first (created_at, then id), each at its current version, paged like A2a (`page`, `page_size`); permission first, then every invalid parameter in one 400, then a foreign, missing or out-of-scope order is one 404; money outside 0..MAX_SAFE_INTEGER fails closed. Reads write no audit row and, like A2a, reuse `authorize`. (g) The draft path guard also covers `/discard`; the shared draft helpers (`findDraft`, `currentVersion`, the view and the audit writer) move to `shipment-draft-store.ts` so the A1 service and the A2b service share them unchanged. (h) Review round 1 (Codex, CHANGES_REQUIRED): a malformed discard body was answered 400 by the route-scoped reader before the permission guard, against (a). The reader now records a discard body problem on the request (malformed or non-UTF-8 JSON, a repeated key, an integer hidden in a fraction or exponent, a non-JSON media type or encoding, more than 16 KiB), drops the body and its `Content-Length`/`Transfer-Encoding` headers so the global parser sees none, drains the stream and continues; the controller raises the recorded 400/413 after the session, permission and shop-session checks. A1 create and save keep D8's reader-first answer. FEAT-SHP-04's waybill link (on main) claims only `status='DRAFT'`, so it cannot attach to or change a DISCARDED draft (409 `SHIPMENT_NOT_EDITABLE`, nothing written), and discard refuses a linked (CREATED) draft the same way.

## Author boundary and scope

In scope (A1): `POST /api/v1/shipment-drafts`, `GET /api/v1/shipment-drafts/{id}` and `PATCH /api/v1/shipment-drafts/{id}`, the migration, OpenAPI and generated contracts, unit and HTTP + PostgreSQL tests. In scope (A2a): `GET /api/v1/shipment-drafts/{id}/versions`, the draft path guard, OpenAPI and generated contracts, unit and HTTP + PostgreSQL tests. In scope (A2b): `POST /api/v1/shipment-drafts/{id}/discard`, `GET /api/v1/shipment-drafts?source_order_id=`, the DISCARDED status migration, OpenAPI and generated contracts, unit and HTTP + PostgreSQL tests. Out of scope: carrier/quote selection and requote (BR-SHP-02), the create command (`DRAFT → CREATING`), outbox events and the web screen.

## Business rules and edge cases

- Tenant comes from the session only; the source order must belong to the same shop.
- Every invalid field is reported in one 400 response and nothing is stored.
- A PATCH must change at least one content field; unknown fields are rejected.
- Audit rows hold the draft id, order id, version and changed field names, never the note text.

## API, event and data impact

New `createShipmentDraft`, `getShipmentDraft`, `updateShipmentDraft`, (A2a) `listShipmentDraftVersions` and (A2b) `discardShipmentDraft` and `listShipmentDraftsForOrder`; migration `20261204210000_feat_shp_01_discard_drafts` adds the DISCARDED status (A2b). Migration `20261202180000_feat_shp_01_shipment_drafts` adds two tables with explicit CHECKs, a partial unique index and an immutability trigger; existing tables are untouched. No outbox event in A1.

## WHERE (key files)

- `apps/api/src/shipment-drafts/shipment-drafts.controller.ts:35` — routes, SessionGuard + PermissionsGuard, `shipment:create_update`; `:53` create, `:66` read, `:73` update.
- `apps/api/src/shipment-drafts/shipment-draft-input.ts:100` — closed create input; `:112` update input; `:124` merge with the order and required fields.
- `apps/api/src/shipment-drafts/shipment-drafts.service.ts:62` — keyed create, replay and one P2002 retry; `:151` read; `:165` versioned update with the conditional claim at `:182`.
- `apps/api/src/shipment-drafts/shipment-draft-access.ts:36` — locked permission and scopes; `:51` read/write access from the order origin.
- `apps/api/src/shipment-drafts/shipment-draft-body-parser.ts:45` and `apps/api/src/shipment-drafts/shipment-draft-error.filter.ts:25` — envelope for every failure.
- `prisma/schema.prisma:895` — `ShipmentDraft` and `ShipmentDraftVersion`; `prisma/migrations/20261202180000_feat_shp_01_shipment_drafts/migration.sql:58` open-draft index, `:74` immutability trigger.
- `docs/product-spec/contracts/openapi.yaml:2793` — `/shipment-drafts` paths; `:5421` `ShipmentDraft*` schemas.
- A2a: `apps/api/src/shipment-drafts/shipment-drafts.controller.ts:75` — versions route; `apps/api/src/shipment-drafts/shipment-draft-history.service.ts:29` — one snapshot: permission, paging, read scope, page and count; `apps/api/src/shipment-drafts/shipment-draft-history.ts:22` paging, `:57` version view with the money guard; `apps/api/src/shipment-drafts/shipment-draft-path-guard.ts:27` undecodable id rewrite, registered at `apps/api/src/body-parsers.ts:32`; `docs/product-spec/contracts/openapi.yaml:3402` path, `:6707` `ShipmentDraftVersion` and its list response.
- A2b: `apps/api/src/shipment-drafts/shipment-draft-lifecycle.service.ts` — `discard` (claim on `(id, version, DRAFT)`, replay of a discarded draft, audit) and `listForOrder`; `apps/api/src/shipment-drafts/shipment-draft-lifecycle.ts` — discard body and list query; `apps/api/src/shipment-drafts/shipment-draft-store.ts` — shared draft reads, `RELEASED_STATUSES` and audit writer; `prisma/migrations/20261204210000_feat_shp_01_discard_drafts/migration.sql` — status CHECK and open-draft index; `docs/product-spec/contracts/openapi.yaml` `/shipment-drafts` GET, `/shipment-drafts/{id}/discard`, `ShipmentDraftDiscardInput`, `ShipmentDraftListResponse`; `apps/api/src/shipment-drafts/shipment-draft-body-parser.ts` `recordedBodyProblem` and the discard deferral, raised in `shipment-drafts.controller.ts` `discard` (D12h).

## Acceptance matrix

| AC/Test ID | Scenario | Expected result | Evidence required |
|---|---|---|---|
| AC-SHP-01-01 | A1. An order operator creates a draft from an in-scope source order with a key, then reads it. | 201 then 200 return status DRAFT, version 1, the order id and the parcel, COD, declared value, payer and note copied from the order as integer VND. | integration, HTTP + PostgreSQL |
| AC-SHP-01-02 | A1. The create is repeated with the same key and body, the key is reused with another body, and a new key targets the same order. | The repeat returns the same draft and one row exists; the changed body gets 409 IDEMPOTENCY_CONFLICT; the new key gets 409 SHIPMENT_DRAFT_EXISTS. A missing key is 400. | integration, HTTP + PostgreSQL |
| AC-SHP-01-03 | A1. Two edits start from version 1; one saves, the other then saves with version 1. | The first returns version 2 with the new values; the stale edit gets 409 VERSION_CONFLICT with current_version 2. Version 1 is kept unchanged and cannot be updated. | integration, HTTP + PostgreSQL |
| AC-SHP-01-04 | A1. Inputs carry an unknown field, fractional COD, partial dimensions, a bad payer, an empty note, an empty PATCH, or a legacy order missing weight. | 400 VALIDATION_ERROR lists every invalid field and nothing is stored. | unit + integration |
| AC-SHP-01-05 | A1. Shop B creates a draft on shop A's order and reads and edits shop A's draft. | Each returns 404 RESOURCE_NOT_FOUND with correlation ID; shop A's draft is unchanged. | integration, HTTP + PostgreSQL |
| AC-SHP-01-06 | A1. No session; a role without shipment:create_update; a user scoped to W1 acts on a W2 order. | 401, then 403. The W1-scoped user gets 404 for the W2 order and draft, and succeeds on W1. | unit + integration |
| AC-SHP-01-07 | A1. Malformed JSON and an oversized body reach the draft routes. | 400 and 413 in the canonical envelope with meta.correlation_id. | integration, HTTP |
| AC-SHP-01-08 | A2a. An operator lists a draft's versions; A2b. discards a draft. | Versions come back newest first with actor and time, paged, under the draft read rule (one 404 otherwise); a discarded draft cannot be edited and frees the order for a new draft (A2b). | unit + integration, HTTP + PostgreSQL |
| AC-SHP-01-09 | B. An operator opens SCR-SHIP-01 for a draft and saves. | The form saves through the API, shows the new version, and on 409 offers reload without losing typed values. | e2e, browser + live API |

## Slice plan and task breakdown

| Slice | Deliverable |
|---|---|
| A1 (this branch) | Create, read and versioned update of one draft. AC-01 to AC-07. |
| A2a (this branch) | Version history of one draft, newest first and paged; draft path guard. AC-08 (history), D11. |
| A2b (this branch) | Discard and the per-order draft list; DISCARDED status. AC-08 (discard), D12. |
| B | SCR-SHIP-01 draft section wired to A1–A2. AC-09. |
| Later | Carrier/quote on the draft and requote (BR-SHP-02) with FEAT-QTE-01; `DRAFT → CREATING` with FEAT-SHP-02. |

- [x] T01 Plan, decisions D1–D10, register and traceability rows.
- [x] T02 A1 tests per AC; causal RED on the unit tests.
- [x] T03 A1 implementation, migration and contracts.
- [ ] T04 Isolated PostgreSQL run of the supertest (controller gate), cross-family review.
- [x] T05 A2a: record D11, write the history unit spec (causal RED observed) and the HTTP + PostgreSQL spec, implement the route, service and path guard.
- [x] T06 A2a: run the history supertest in CI; cross-family review of the exact head.
- [x] T07 A2b: record D12, write the lifecycle unit spec (causal RED observed) and the HTTP + PostgreSQL spec, implement discard, the per-order list and the migration.
- [ ] T08 A2b: run the lifecycle supertest in CI; cross-family review of the exact head. Round 1 (Codex): CHANGES_REQUIRED, P1 malformed discard body answered before the permission guard; fixed (D12h). Round 2: pending.

## Constitution check

- [x] Tenant from session on every query; empty scope denies; cross-tenant negative test per endpoint.
- [x] Integer VND only; no float money.
- [x] No PII in the draft or its audit.
- [x] Additive migration; existing rows and consumers unchanged.

## Verify & RED

```sh
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/shipment-drafts/shipment-drafts.unit.spec.ts
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test --test-concurrency=1 src/shipment-drafts/shipment-drafts.supertest.spec.ts
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/shipment-drafts/shipment-draft-history.unit.spec.ts
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test --test-concurrency=1 src/shipment-drafts/shipment-draft-history.supertest.spec.ts
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/shipment-drafts/shipment-draft-lifecycle.unit.spec.ts
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/shipment-drafts/shipment-draft-body-parser.unit.spec.ts
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test --test-concurrency=1 src/shipment-drafts/shipment-draft-lifecycle.supertest.spec.ts
```

| AC | Test | Observed |
|---|---|---|
| AC-SHP-01-04, 06, 07 | `apps/api/src/shipment-drafts/shipment-drafts.unit.spec.ts` | RED (Claude, 2026-12-02): with NFC normalisation removed, the missing-payer check disabled and the tenant-wide write exclusion dropped, 1 pass / 3 fail. GREEN: 4 pass / 0 fail. |
| AC-SHP-01-01, 02, 03, 05, 06, 07 | `apps/api/src/shipment-drafts/shipment-drafts.supertest.spec.ts` | Written, not run by the author (no local database by rule). Run in the isolated gate with an injected `DATABASE_URL`. |
| AC-SHP-01-08 (A2a) | `apps/api/src/shipment-drafts/shipment-draft-history.unit.spec.ts` | RED (Claude, 2026-12-03): with versions sorted oldest first, paging read before permission, the COD range guard removed and the path guard disabled, 1 pass / 4 fail. GREEN: 5 pass / 0 fail. |
| AC-SHP-01-08 (A2a) | `apps/api/src/shipment-drafts/shipment-draft-history.supertest.spec.ts` | Written and type-checked, not run by the author (no local database by rule); runs in CI from `apps/api/test-manifest/435-shipment-draft-versions.txt`. |
| AC-SHP-01-08 (A2b) | `apps/api/src/shipment-drafts/shipment-draft-lifecycle.unit.spec.ts` | RED (Claude, 2026-12-03): with the discarded-draft replay removed, DISCARDED left out of the released statuses, the list query read before permission and `/discard` dropped from the path guard, 3 pass / 4 fail. GREEN: 7 pass / 0 fail. |
| AC-SHP-01-08 (A2b, D12h) | `apps/api/src/shipment-drafts/shipment-draft-body-parser.unit.spec.ts` | RED (Claude, 2026-12-03): with the discard deferral disabled (reader answers first), 2 pass / 2 fail. GREEN: 4 pass / 0 fail. The supertest adds malformed JSON from a caller without the permission (403) and from the owner (400 `INVALID_JSON`); `waybill-link.unit.spec.ts` adds a DISCARDED draft refused 409 with nothing written (guard check, GREEN on first run). |
| AC-SHP-01-08 (A2b) | `apps/api/src/shipment-drafts/shipment-draft-lifecycle.supertest.spec.ts` | Written and type-checked, not run by the author (no local database by rule); runs in CI from `apps/api/test-manifest/1600-shipment-draft-discard.txt`. |

## Verification commands

```sh
pnpm.cmd exec prisma generate
pnpm.cmd contract:generate
pnpm.cmd contract:check
pnpm.cmd format:check
pnpm.cmd lint
pnpm.cmd typecheck
python docs/product-spec/scripts/validate_docs.py
node tools/ai-brain/validate-work-item.js --wi FEAT-SHP-01 --file docs/product-spec/work-items/FEAT-SHP-01.md --register docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv --strict
BASE_SHA=$(git merge-base HEAD origin/main) "/c/Program Files/Git/bin/bash.exe" tools/openspec-check/run.sh
git diff --check origin/main...HEAD
```

## Residual limitations

Version history ships in A2a, discard and the per-order draft list in A2b (D12); the web screen waits for B. A discarded draft cannot be restored; a new draft is created instead. The history read, like the A1 detail read, takes the actor row lock through `authorize`. A draft does not yet hold a carrier or quote, and edits do not trigger a requote until quotes exist (BR-SHP-02). `shipment_drafts` is merchant-scoped in every query but not yet under the orders RLS policy.
