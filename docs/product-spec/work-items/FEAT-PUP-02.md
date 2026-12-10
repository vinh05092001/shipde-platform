# FEAT-PUP-02 — A warehouse records which parcels the courier actually took for a pickup request

## Control

| Field | Value |
|---|---|
| Work Item ID | `FEAT-PUP-02` |
| Feature ID | `FEAT-PUP-02` |
| Status | `IN_PROGRESS` |
| Delivery order | 60, S04, Shipment, pickup and labels |
| Dependencies | Registered prerequisite `TASK-FOUND-04` (MERGED). Stacked on `FEAT-PUP-01` Slice A1 (`feat/feat-pup-01-a1`, PASSed, not yet merged): reuses its `pickup_requests`/`pickup_request_items` tables, scope helpers, body reader and controller. Uses `FEAT-RBAC-01`/`FEAT-RBAC-02` permissions and scopes and the `FEAT-TRK-04` non-locking actor read. |
| Assigned author | `CLAUDE` |
| Difficulty | `L3` |
| Reuse Decision | `IN_REPO` |
| Risk | HIGH. The handover is the shop's evidence of what the carrier received; a wrong or duplicated record shifts liability for lost parcels and leaves untaken parcels stuck in a closed pickup. |
| Allowed paths | `apps/api/src/pickup-requests/pickup-handover*`, `apps/api/src/pickup-requests/pickup-request-http.ts`, `apps/api/src/pickup-requests/pickup-requests.controller.ts`, `apps/api/src/pickup-requests/pickup-requests.module.ts`, `apps/api/test-manifest/1080-pickup-handover.txt`, `prisma/schema.prisma`, `prisma/migrations/20261203220000_feat_pup_02_pickup_handovers/**`, `docs/product-spec/contracts/openapi.yaml`, `packages/contracts/src/openapi.ts`, `packages/contracts/src/index.ts`, this Work Item, its register row and its TRACEABILITY row. Slice B adds `apps/web/src/features/pickup-handover/**`, `apps/web/src/app/pickups/[id]/handover/page.tsx`, `apps/web/src/tests/pickup-handover*.test.ts` and `apps/web/e2e/pickup-handover*.ts`. |
| Reviewer | Codex, fresh cross-family review of the exact implementation head |
| Branch | `feat/feat-pup-02-b` |
| Pull Request | A1 #924 (merged from `feat/feat-pup-02-a1`). Slice B pending, proposed title `[FEAT-PUP-02] Slice B: a warehouse keeper ticks the parcels the courier took and sees expected against handed over`. |

## Business outcome

When the courier arrives, the warehouse keeper ticks the parcels the courier takes and records the handover once for the pickup request. The record shows every expected shipment as handed over or missing, with counts, who recorded it and when. A missing parcel leaves the request so it can be booked on another pickup, and a retry never records a second handover. [Catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) · [UC-SHIP-04](../docs/02-business/USE-CASES.md#uc-ship-04-print-labels-and-request-pickup)

## Source references

| Authority | Applies here |
|---|---|
| [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) | FEAT-PUP-02: expected vs handed-over parcel evidence. |
| [Actors](../docs/01-product/ACTORS-PERSONAS.md) | WAREHOUSE_OPERATOR: pickup handover and evidence, warehouse-scoped. |
| [RBAC matrix](../docs/02-business/RBAC-APPROVAL-MATRIX.md) | "Print/hand over": owner, ops manager, order operator, warehouse A (seeded `shipment:print_handover`). |
| [Error and idempotency](../docs/05-api-integrations/ERROR-IDEMPOTENCY-RETRY.md) | Commands take an Idempotency-Key; same key and request returns the existing result, another request is `IDEMPOTENCY_CONFLICT`. |
| [State machines](../docs/02-business/STATE-MACHINES.md#shipment) | `PICKED` follows the carrier's own pickup event; the handover record does not move shipment states in A1. |

## Preconditions and dependencies

A pickup request exists (FEAT-PUP-01 A1) with its open items (`released_at` null). `shipment:print_handover` is seeded for OWNER and WAREHOUSE.

## Decisions and clarification markers

Decided by Claude under the Operator's standing authorization (2026-12-01); the Operator may override.

1. **D1 — Own tables.** A1 adds `pickup_handovers` (one per request: status `COMPLETE`/`PARTIAL`, expected and handed-over counts, key, hash, recorder, database time) and `pickup_handover_items` (one row per expected shipment, outcome `HANDED_OVER`/`MISSING`). CHECKs bind the counts to 1–100 and `COMPLETE` to equal counts. The request's own status stays `REQUESTED` and shipment states are not moved (the carrier's pickup event does that). Marker: a request status for "handed over" arrives with FEAT-PUP-01 A2's state list.
2. **D2 — Access and scope.** Both routes require `shipment:print_handover`. The record locks the actor with `lockAndAuthorizeActor` in the RepeatableRead snapshot and applies the FEAT-PUP-01 rules to the stored request: readable (warehouse/branch and carrier-account read scope; tenant-wide search widens reads) else 404, writable (resolved warehouse and account grants, never tenant-wide) else 403 `SCOPE_FORBIDDEN`. The read uses the non-locking `readTrackingActor`. Foreign, missing, malformed and out-of-scope ids and a request without a handover are one 404. PLATFORM_ADMIN is refused.
3. **D3 — Input.** Body `{handed_over_shipment_ids}`: 0–100 UUIDs, no repeats (an empty list records that the courier took nothing). Key and body errors are listed in one 400; an unknown property is `body` `UNKNOWN_FIELD`, never by name. Every listed shipment must be an open shipment of this request, else 409 `HANDOVER_NOT_ALLOWED` with one `NOT_IN_REQUEST` field per index; nothing is said about whether that shipment exists elsewhere.
4. **D4 — When.** A handover is recorded from 00:00 of the pickup date in Vietnam (UTC+7) by the database clock; earlier is 409 `PICKUP_NOT_DUE`. A late handover is allowed, since couriers run late.
5. **D5 — Once, idempotent.** One handover per request (unique `pickup_request_id`). The key (16–128 characters) is unique per shop with no expiry; the hash covers the request id and the sorted lower-cased ids. The key is looked up after permission and scope, so a replay is authorised like a first record and returns the stored handover; another body is `IDEMPOTENCY_CONFLICT`; another key on a recorded request is `HANDOVER_ALREADY_RECORDED`. A concurrent record surfaces as a unique violation and is retried once in a new snapshot (replay or 409), then 409 `HANDOVER_ALREADY_RECORDED`. Isolation is RepeatableRead (`inScopeSnapshot`).
6. **D6 — Missing parcels.** Each missing shipment's request item gets `released_at` (database time), so it leaves the open-shipment index and can join another pickup request; handed-over shipments stay held. The audit row (`PICKUP_HANDOVER_RECORD`) holds the request id and counts only, and the correlation id only in UUID form.
7. **D7 — Transport.** The FEAT-PUP-01 route-scoped reader now also reads `POST /{id}/handover` with the same strict JSON, 16 KiB and Content-Length rules; a body on the handover read is refused with 400. The `%FF` rewrite covers the `/handover` suffix, so an undecodable id gets the canonical 404. Responses are `Cache-Control: private, no-store` without ETag, errors in the `/orders` canonical envelope.
8. **D8 — Slice B mount.** No SCR-PICK-01 pickup screen (`/pickups`) exists on main yet; FEAT-PUP-01 Slice B builds it. The handover is a standalone `PickupHandoverPanel` on its own route `/pickups/{id}/handover`, so the pickup screen links to it once it exists. Slice B depends only on the merged A1 contracts of FEAT-PUP-01 (`getPickupRequest`) and FEAT-PUP-02 (`recordPickupHandover`, `getPickupHandover`).
9. **D9 — Reads and states.** The screen reads `getPickupRequest` first: 401 is the signed-out state, 403 the dedicated forbidden state, 404 not found, anything else or an off-contract answer the error state with retry. It then reads `getPickupHandover`: 200 shows the recorded handover; 404 on a readable request means none is recorded yet, so the checklist of the request's shipments is shown. Both answers are decoded strictly (closed objects, the asked-for request id, counts that add up); server error text is never shown, only a fixed message and the correlation id. Parcels are listed by shipment id, because neither read carries waybill codes; codes on the list wait for the FEAT-PUP-01 Slice B pickup screen.
10. **D10 — Record once.** Nothing is ticked at first; "Chọn tất cả" and "Bỏ chọn" help. Recording opens a confirmation sheet naming the handed-over and missing counts and saying that missing parcels leave the request. The send uses an Idempotency-Key `web-handover-<32 hex>` held per request in sessionStorage with the ticked ids, so a reload or "Kiểm tra lại" after an unknown outcome repeats the same key and body and never records a second handover. A 201 or any answer that records nothing frees the key; a network failure or 5xx keeps it. 409 `HANDOVER_ALREADY_RECORDED` reloads and shows the stored handover; `PICKUP_NOT_DUE` says the handover opens on the pickup date; `HANDOVER_NOT_ALLOWED` asks for a reload; `IDEMPOTENCY_CONFLICT` frees the key and asks to confirm again.
11. **D11 — Result.** The recorded view shows COMPLETE or PARTIAL, expected, handed-over and missing counts, each shipment's outcome, the recording time in Vietnam time and the correlation id, all from the API answer; no success is shown without a 201 or 200.

## Author boundary and scope

In scope (A1): `POST` and `GET /api/v1/pickup-requests/{id}/handover`, the migration, OpenAPI and generated contracts, unit and HTTP + PostgreSQL tests. Out of scope: photo or signature attachments, courier identity, parcels outside the request, shipment state changes, corrections and the web screen.

## Business rules and edge cases

- Tenant comes from the session only; the request and its items are read under the session's shop.
- Expected shipments are the request's open items at record time; the record lists every one of them.
- Audit rows hold ids and counts, never free text.

## API, event and data impact

New `recordPickupHandover` and `getPickupHandover`. Migration `20261203220000_feat_pup_02_pickup_handovers` adds two tables with explicit CHECKs and composite tenant foreign keys; existing tables are untouched (a request's items only gain `released_at` values). No outbox event in A1.

## WHERE (key files)

- `apps/api/src/pickup-requests/pickup-handover-input.ts:17` — closed input; `:55` due rule.
- `apps/api/src/pickup-requests/pickup-handover.service.ts:93` — keyed record and one retry; `:116` scope, key, once, due and set checks in one snapshot; `:189` store, release, audit; `:247` read.
- `apps/api/src/pickup-requests/pickup-requests.controller.ts:65` — handover routes.
- `apps/api/src/pickup-requests/pickup-request-http.ts:9` — handover body route; `:14` `%FF` rewrite.
- `prisma/migrations/20261203220000_feat_pup_02_pickup_handovers/migration.sql` — tables, CHECKs, keys.
- `docs/product-spec/contracts/openapi.yaml:3483` — `/pickup-requests/{id}/handover`; `:7102` `PickupHandover*` schemas.
- `apps/web/src/features/pickup-handover/` — Slice B: `handover-api.ts` strict decode and failure mapping, `handover-key.ts` the held key, `usePickupHandover.ts` the reads, `PickupHandoverPanel.tsx` checklist and send, `HandoverResult.tsx` the recorded view.

## Acceptance matrix

| AC/Test ID | Scenario | Expected result | Evidence required |
|---|---|---|---|
| AC-PUP-02-01 | A1. A keeper records that the courier took one of two shipments of a due request, then reads it. | 201 then 200: PARTIAL, expected 2, handed over 1, missing 1, each shipment's outcome; the missing shipment can be booked again, the handed-over one cannot. | unit + integration |
| AC-PUP-02-02 | A1. The record is repeated with the same key, the key is reused with another body, another key is used, and the key is missing. | Same handover; 409 IDEMPOTENCY_CONFLICT; 409 HANDOVER_ALREADY_RECORDED; 400; one handover stored. | unit + integration |
| AC-PUP-02-03 | A1. A listed shipment is not in the request; a request for tomorrow is handed over today. | 409 HANDOVER_NOT_ALLOWED with NOT_IN_REQUEST at its index; 409 PICKUP_NOT_DUE; nothing stored. | unit + integration |
| AC-PUP-02-04 | A1. Inputs carry an unknown field, a bad or repeated id, no list, a bad key. | 400 VALIDATION_ERROR lists every field without echoing names. | unit |
| AC-PUP-02-05 | A1. Shop B records and reads a handover of shop A's request. | 404 RESOURCE_NOT_FOUND with correlation ID; nothing stored. | integration, HTTP + PostgreSQL |
| AC-PUP-02-06 | A1. No session; a role without shipment:print_handover; a keeper scoped to W2 acts on a W1 request; tenant-wide search without a warehouse grant; a keeper without the carrier-account grant. | 401; 403; 404, and 201 on W2; 403 SCOPE_FORBIDDEN; 404. | unit + integration |
| AC-PUP-02-07 | A1. Malformed, duplicate-key and oversized bodies, a body on the read, an undecodable id. | 400, 400, 413, 400 in the canonical envelope; 404 for `%FF`. | unit + integration |
| AC-PUP-02-08 | B. The keeper ticks parcels on the pickup screen and records the handover. | The screen shows expected vs handed over from the API. | e2e |

## Slice plan and task breakdown

| Slice | Deliverable |
|---|---|
| A1 (this branch) | Record and read the handover. AC-01 to AC-07. |
| B (`feat/feat-pup-02-b`) | Handover screen `/pickups/{id}/handover`, D8–D11. AC-08. Deferred: waybill codes on the list (FEAT-PUP-01 B), photo/signature evidence, corrections. |

- [x] T01 Plan, decisions D1–D7, register and traceability rows.
- [x] T02 A1 tests per AC; causal RED on the unit tests.
- [x] T03 A1 implementation, migration and contracts.
- [ ] T04 Isolated PostgreSQL run of the supertest (controller gate), cross-family review.
- [ ] T05 Slice B: handover route, panel, strict decode, held key, unit test and interaction suite (AC-08); independent review.

## Constitution check

- [x] Tenant from session on every query; empty scope denies; cross-tenant negative test per endpoint.
- [x] No money fields; no PII in the request, response or audit.
- [x] Additive migration; existing rows and consumers unchanged.

## Verify & RED

```sh
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/pickup-requests/pickup-handover.unit.spec.ts
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test --test-concurrency=1 src/pickup-requests/pickup-handover.supertest.spec.ts
```

| AC | Test | Observed |
|---|---|---|
| AC-PUP-02-01…04, 06, 07 | `apps/api/src/pickup-requests/pickup-handover.unit.spec.ts` | RED (Claude, 2026-12-03), one mutation at a time: missing-shipment release removed → 5 pass / 1 fail (AC-01); NOT_IN_REQUEST check removed → 5 / 1 (AC-03); one-handover check removed → 5 / 1 (AC-02); write-scope check removed → 5 / 1 (AC-06); due check removed → 5 / 1 (AC-03). GREEN: 6 pass / 0 fail. The FEAT-PUP-01 unit spec stays 10 / 0. |
| AC-PUP-02-08 | `apps/web/src/tests/pickup-handover.test.ts` (`bun test ./src/tests/pickup-handover.test.ts` from apps/web) | Slice B RED (Claude, 2026-12-04), one mutation at a time: `keepsKey` always true → 5 pass / 1 fail; handed-over count check removed → 5 / 1; request-id match removed → 5 / 1. GREEN: 6 pass / 0 fail. |
| AC-PUP-02-08 | `apps/web/e2e/pickup-handover.interactions.spec.ts` | Written and type-checked, not run by the author (no local Playwright by rule); runs in CI `test:interactions`. |
| AC-PUP-02-01…03, 05…07 | `apps/api/src/pickup-requests/pickup-handover.supertest.spec.ts` | Written and type-checked, not run by the author (no local database by rule). Run in the isolated gate with an injected `DATABASE_URL`. |

## Review log

| Round | Head | Verdict | Findings and fixes |
|---|---|---|---|
| 1 | pending | pending | Fresh cross-family review of the implementation head. |

## Verification commands

```sh
pnpm.cmd exec prisma generate
pnpm.cmd contract:generate
pnpm.cmd contract:check
pnpm.cmd format:check
pnpm.cmd lint
pnpm.cmd typecheck
python docs/product-spec/scripts/validate_docs.py
node tools/ai-brain/validate-work-item.js --wi FEAT-PUP-02 --file docs/product-spec/work-items/FEAT-PUP-02.md --register docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv --strict
git diff --check origin/main...HEAD
```

## Residual limitations

No photo, signature or courier identity is captured in A1; the evidence is the per-shipment outcome, counts, recorder and database time. A recorded handover cannot be corrected yet (a later slice). The handover items' shipment foreign key is single-column (`shipments` has no `(id, merchant_id)` key); the service links only shipments already held by the session shop's request.

## Follow-up: pickup handover presentation (2026-12-10)
- Use the shared icon header, white sections, status pills, semantic totals and stacked results at mobile widths.
- Keep parcel IDs and lookup codes behind technical disclosures; selection, confirmation, authorization and retry semantics are unchanged.
- AC-PUP-02-08: name the request summary “Thông tin yêu cầu lấy hàng” so its landmark is distinct from the handover panel. The existing axe assertion caught the duplicate name; all six Chromium handover interactions pass with the new heading.
